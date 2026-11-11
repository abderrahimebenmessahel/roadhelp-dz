/**
 * The RBAC guard: bearer-token verification, principal loading, and the `@roles` whitelist.
 *
 * The guard's contract, from AGENTS.md §2.8 ("fail closed") and docs/SECURITY.md §3 (Spoofing,
 * Elevation of privilege):
 *
 *  - any error denies: a missing header, a malformed token, a bad signature, a wrong issuer, an
 *    expired token, a token minted under an older `TOKEN_VERSION`, a suspended or deleted account;
 *  - the account's status is re-read from the database on every request, so a suspension takes
 *    effect immediately instead of lingering until the token expires (docs/SECURITY.md §3-E);
 *  - the response never distinguishes "expired" from "forged" from "suspended".
 *
 * What the guard deliberately does NOT do: check `consent_given_at`. Consent gates what a user may
 * DO (docs/SECURITY.md §4, Law 18-07) and is a service-level rule answered with
 * `legal_consent_missing`; the guard answers only "who is calling, and may that role call this".
 */

import {
  CanActivate,
  ExecutionContext,
  Inject,
  Injectable,
  Logger,
  SetMetadata,
} from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import { DomainError } from "@roadhelp/shared";
import type { Locale, UserRole } from "@roadhelp/shared";
import { AuthDependencyUnavailableError, UnauthenticatedError } from "./auth.errors.js";
import { isActiveUserStatus, parseLocale, parseUserRole } from "./auth.store.js";
import type { AuthStore, UserRow } from "./auth.store.js";
import { AUTH_STORE } from "./auth.tokens.js";
import { TokenService } from "./token.service.js";

/** Metadata key for the route's accepted roles (`@Roles`). */
export const ROLES_KEY = "roadhelp:roles";
/** Metadata key for a route that needs no authentication (`@Public`). */
export const PUBLIC_KEY = "roadhelp:public";

/**
 * The principal the guard attaches to `request.user`.
 *
 * The field is `userId`, not `id`, and that is a bug fix rather than a preference: `readCaller`
 * (`apps/api/src/audit/caller.decorator.ts`) reads `userId`, so a principal shaped `{ id, role }` was
 * invisible to every `@CurrentCaller()` route — an authenticated request was answered
 * `401 unauthenticated` while the guard had succeeded. The regression test in `auth.guard.spec.ts`
 * asserts the two shapes agree.
 */
export interface AuthenticatedUser {
  readonly userId: string;
  readonly role: UserRole;
  readonly locale: Locale;
}

/**
 * The slice of the HTTP request the guard reads and writes.
 *
 * Declared locally rather than by augmenting Express's `Request`: an augmentation is global state
 * for one module's convenience, and the guards other modules declare in later phases should not
 * inherit this module's shape.
 */
export interface GuardRequest {
  readonly headers: Readonly<Record<string, string | string[] | undefined>>;
  user?: AuthenticatedUser;
}

/**
 * Declare the roles a route accepts.
 *
 * An empty list is not "no roles" — it means "any authenticated user", which is what a route with
 * no decorator means too. Route-level metadata beats class-level, so a controller can declare a
 * default and a single route can narrow it.
 */
export const Roles = (...roles: readonly UserRole[]): MethodDecorator & ClassDecorator =>
  SetMetadata(ROLES_KEY, [...roles]);

/** Mark a route as needing no authentication (health, the OTP entry points themselves). */
export const Public = (): MethodDecorator & ClassDecorator => SetMetadata(PUBLIC_KEY, true);

const BEARER_PATTERN = /^Bearer\s+(.+)$/i;

@Injectable()
export class AuthGuard implements CanActivate {
  private readonly logger = new Logger(AuthGuard.name);

  // Explicit tokens on every parameter, for the reason documented on AuthService's constructor:
  // the repo's test runner does not emit `design:paramtypes`, so a type-identified parameter would
  // arrive as `undefined` under test — and a guard with an undefined reflector is a guard that
  // cannot read a route's metadata.
  constructor(
    @Inject(Reflector) private readonly reflector: Reflector,
    @Inject(TokenService) private readonly tokens: TokenService,
    @Inject(AUTH_STORE) private readonly store: AuthStore,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const isPublic = this.reflector.getAllAndOverride<boolean>(PUBLIC_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (isPublic === true) return true;

    const request = context.switchToHttp().getRequest<GuardRequest>();
    const token = bearerToken(request.headers["authorization"]);
    if (token === null) {
      throw new UnauthenticatedError("This endpoint requires a bearer access token.");
    }

    // Verification fails closed inside TokenService (signature, issuer, audience, expiry, and the
    // deployment-wide token version all checked there).
    const claims = await this.tokens.verifyAccessToken(token);

    const user = await this.loadUser(claims.sub);
    if (user === null) {
      throw new UnauthenticatedError("This session is no longer valid. Please sign in again.");
    }

    const principal: AuthenticatedUser = {
      userId: user.id,
      role: parseUserRole(user.role),
      locale: parseLocale(user.locale),
    };
    request.user = principal;

    // The type argument keeps `undefined` because the call can genuinely return nothing — a route
    // without `@Roles` has no metadata to read — and Nest's own overload omits that. Trusting the
    // declared type would turn a missing-metadata read into a crash on `.length`.
    const required = this.reflector.getAllAndOverride<UserRole[] | undefined>(ROLES_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (required !== undefined && required.length > 0 && !required.includes(principal.role)) {
      throw new DomainError(
        "forbidden",
        `This endpoint requires the ${required.join(" or ")} role.`,
      );
    }
    return true;
  }

  /**
   * Load the account behind the token's subject, or null when it cannot act.
   *
   * A database failure is NOT null: it throws, so an identity-store outage denies with a truthful
   * 503 instead of a misleading "not signed in". Only the affirmative answers — missing account,
   * suspended, deleted — fall through to a 401.
   */
  private async loadUser(userId: string): Promise<UserRow | null> {
    let user: UserRow | null;
    try {
      user = await this.store.findUserById(userId);
    } catch (error) {
      this.logger.error(
        `identity lookup failed for ${userId}: ${error instanceof Error ? error.message : String(error)}`,
      );
      throw new AuthDependencyUnavailableError("postgres (identity lookup)");
    }
    if (user === null || !isActiveUserStatus(user.status)) return null;
    return user;
  }
}

/** Extract the token from an `Authorization: Bearer <token>` header, or null if there isn't one. */
function bearerToken(header: string | string[] | undefined): string | null {
  if (typeof header !== "string") return null;
  const match = BEARER_PATTERN.exec(header.trim());
  if (match === null) return null;
  const token = match[1];
  if (token === undefined || token.length === 0) return null;
  return token;
}
