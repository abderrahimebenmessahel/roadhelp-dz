/**
 * Rate limiting for the dispatch routes.
 *
 * Why this exists: the Phase 2 security audit found that no authenticated route created in Phase 2
 * was rate-limited at all. The OTP endpoints had a Redis fixed-window limiter since Phase 1, but
 * `POST /v1/requests` performs an OSRM call and a database transaction per request, and
 * `POST /v1/providers/me/location` performs a write plus a socket emit per request. Both are exactly
 * the shape of a request that is cheap for the client and expensive for the platform.
 *
 * This guard reuses the Phase 1 store (`RateLimitStore`, Redis fixed-window) rather than a second
 * implementation: the OTP limiter already fails loudly when Redis is unavailable
 * (`IntegrationNotConfiguredError` at boot), so the same is true here by construction.
 *
 * It is applied per route, with a decorator, rather than globally: the health and OTP endpoints are
 * already limited on their own terms, and a global limit with one budget would either be too tight
 * for the customer's polling or too loose for the expensive routes.
 */

import {
  CanActivate,
  ExecutionContext,
  HttpException,
  HttpStatus,
  Inject,
  Injectable,
  Logger,
  SetMetadata,
} from "@nestjs/common";
import type { RateLimitDecision, RateLimitStore } from "../auth/rate-limit.store.js";
import { RATE_LIMIT_STORE } from "../auth/auth.tokens.js";
import { Reflector } from "@nestjs/core";
import { readCaller } from "../audit/caller.decorator.js";

/** The metadata key this module's decorator sets. */
export const RATE_LIMIT_KEY = "roadhelp:rate-limit";

/** What a route declares about its own budget. */
export interface RateLimitRule {
  /** Requests permitted per window, per caller. */
  readonly limit: number;
  /** The window, in seconds. */
  readonly windowSeconds: number;
}

/**
 * Declare a route's rate limit.
 *
 * The budget is per CALLER (the authenticated user), not per IP: a customer behind Algeria's CGNAT
 * shares an address with half a city, so an IP budget would throttle strangers and never the abusive
 * client. An unauthenticated caller is limited by its own key (null), so a stream of anonymous
 * requests also has a budget.
 */
export const RateLimit = (limit: number, windowSeconds = 60): MethodDecorator =>
  SetMetadata(RATE_LIMIT_KEY, { limit, windowSeconds } satisfies RateLimitRule);

@Injectable()
export class RateLimitGuard implements CanActivate {
  private readonly logger = new Logger(RateLimitGuard.name);

  constructor(
    @Inject(RATE_LIMIT_STORE) private readonly store: RateLimitStore,
    // The same reflector the RBAC guard uses, for the same reason: metadata is read through Nest's
    // own API rather than by reaching for `Reflect` directly.
    @Inject(Reflector) private readonly reflector: Reflector,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const rule = this.reflector.get<RateLimitRule | undefined>(
      RATE_LIMIT_KEY,
      context.getHandler(),
    );
    // No decorator means no budget: the guard is applied per controller, and the routes that carry
    // no `@RateLimit` are the cheap ones.
    if (rule === undefined) return true;

    const request = context.switchToHttp().getRequest<{
      headers: Readonly<Record<string, string | string[] | undefined>>;
      user?: unknown;
    }>();
    // The authenticated user, or a stable anonymous key: a request that cannot identify itself is
    // limited as one bucket, not exempted.
    const caller = readCaller(request.user);
    const key = `dispatch:${caller?.userId ?? "anonymous"}`;

    let decision: RateLimitDecision;
    try {
      decision = await this.store.consume(key, rule.limit, rule.windowSeconds);
    } catch (error) {
      // A rate-limit store outage denies (fail closed), and says why: "we could not check" is not
      // "go ahead" (docs/SECURITY.md §3, Denial of service).
      this.logger.error(
        `rate-limit store failed for ${key}: ${error instanceof Error ? error.message : String(error)}`,
      );
      throw new HttpException(
        "The rate limiter is unavailable, so this request is refused rather than allowed.",
        HttpStatus.SERVICE_UNAVAILABLE,
      );
    }

    if (!decision.allowed) {
      throw new HttpException(
        {
          code: "rate_limited",
          detail: "Too many requests. Try again shortly.",
          retryAfterSeconds: decision.retryAfterSeconds,
        },
        HttpStatus.TOO_MANY_REQUESTS,
        { cause: undefined },
      );
    }
    return true;
  }
}
