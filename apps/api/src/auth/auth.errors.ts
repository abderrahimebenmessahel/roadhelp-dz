/**
 * The auth module's own error types.
 *
 * `@roadhelp/shared` fixes `ValidationError`'s code to `invalid_input` — correct for a malformed
 * body, wrong for a failed authentication, which must carry `unauthenticated` so the RFC 7807 filter
 * answers 401 (not 400) and a client can switch on a stable code (docs/API-DESIGN.md §1). Rather
 * than loosen a shared domain type, the auth module declares the codes it needs.
 *
 * Each class maps to an HTTP status through the existing `ProblemDetailsFilter`
 * (`apps/api/src/common/problem-details.filter.ts`) — no route writes a status by hand.
 */

import { DomainError } from "@roadhelp/shared";

/** An authentication failure: bad, expired, rotated or replayed credential. */
export class UnauthenticatedError extends DomainError {
  constructor(message: string) {
    super("unauthenticated", message);
  }
}

/** A rate-limited request, carrying the `Retry-After` value the response must set. */
export class RateLimitedError extends DomainError {
  readonly retryAfterSeconds: number;

  constructor(message: string, retryAfterSeconds: number) {
    super("rate_limited", message, { retryAfterSeconds });
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

/**
 * The auth module depends on Redis and Postgres; when either is unreachable the request is denied
 * with `integration_unavailable` (503), never allowed through on a degraded path
 * (docs/SECURITY.md §3, Denial of service). The underlying error is logged by the caller and
 * deliberately kept out of the response (AGENTS.md §2.8).
 */
export class AuthDependencyUnavailableError extends DomainError {
  constructor(dependency: string) {
    super(
      "integration_unavailable",
      `The authentication service depends on ${dependency}, which is currently unavailable. The request was not processed.`,
      { dependency },
    );
  }
}
