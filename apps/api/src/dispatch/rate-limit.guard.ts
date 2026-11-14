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
 * The budget is keyed per CALLER (the authenticated user) on the authenticated surface: a customer
 * behind Algeria's CGNAT shares an address with half a city, so an IP budget would throttle
 * strangers and never the abusive client. A PUBLIC route (the emergency numbers) has no caller — by
 * design, a stranded driver may have no account — and there the only stable identity is the socket
 * address, which is what that route budgets by instead.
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
      method?: string;
      route?: { path?: string };
      path?: string;
      ip?: string;
      socket?: { remoteAddress?: string };
    }>();
    // The authenticated user is the bucket when there is one. A PUBLIC route (the emergency
    // numbers) has no caller at all, and those are the only routes this applies to for an
    // anonymous request — there the only stable identity is the socket address, with `trust proxy`
    // already applied by main.ts so a proxy's X-Forwarded-For is honoured. An authenticated route
    // still budgets by user, because Algeria's CGNAT means an IP budget would throttle strangers and
    // never the abusive client.
    const caller = readCaller(request.user);
    const anonymous = request.ip ?? request.socket?.remoteAddress ?? "unknown";
    // The key carries the route AND the window, not just the caller. One bucket per caller meant
    // every dispatch route shared it: eleven cheap reads (budget 120/min) consumed the single
    // window that `POST /requests` (budget 10/min) is supposed to have to itself, so a driver who
    // polled a finished job could not open a new one — a limiter that is stricter than any documented
    // budget is still a defect (KL-29's per-route numbers were a promise the key did not keep).
    const route = request.route?.path ?? request.path ?? "unknown";
    const key = `dispatch:${caller?.userId ?? `ip:${anonymous}`}:${request.method ?? "GET"} ${route}:${String(rule.windowSeconds)}`;

    // The response is announced on BOTH paths, because docs/API-DESIGN.md §1 promises
    // `X-RateLimit-Limit/Remaining/Reset` on every limited route and `429` with `Retry-After` — and
    // until now the guard set none of them, so a client that followed the published contract had to
    // read a sentence to learn its budget. The store already returns every number.
    //
    // Optional-chained twice: the unit suite's fake execution context carries no response object at
    // all, and a guard that crashes because a test stub lacks `setHeader` is testing the stub rather
    // than the budget.
    const response = context
      .switchToHttp()
      .getResponse<{ setHeader?: (name: string, value: string) => void } | undefined>();
    const announce = (d: RateLimitDecision): void => {
      response?.setHeader?.("X-RateLimit-Limit", String(d.limit));
      response?.setHeader?.("X-RateLimit-Remaining", String(d.remaining));
      response?.setHeader?.("X-RateLimit-Reset", String(d.resetSeconds));
    };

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

    announce(decision);

    if (!decision.allowed) {
      // `code` is the documented `rate_limited` the API-DESIGN's error table names, and
      // `retryAfterSeconds` is the retry hint: the problem-details filter passes both through, so a
      // client can back off on a machine-readable answer instead of parsing a sentence. `Retry-After`
      // is the same number in the header the RFC names, for clients that read headers rather than
      // problem documents.
      response?.setHeader?.("Retry-After", String(Math.max(1, decision.retryAfterSeconds)));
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
