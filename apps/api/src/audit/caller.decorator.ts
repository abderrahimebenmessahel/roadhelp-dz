/**
 * Who is calling, as the transport can prove it.
 *
 * The caller is the actor every audit row records, so the type lives beside the audit log. The
 * decorator lives here too, because the directory and the providers modules both need it and neither
 * should invent its own (a second, subtly different "current user" is how object-level authorization
 * quietly stops being checked in one place).
 *
 * The rule this file enforces (docs/SECURITY.md §3, E — Elevation of privilege): the caller is only
 * ever what the authentication guard attached to the request. A missing or malformed `user` is
 * `unauthenticated`, never a default role and never a role taken from the request body — a request
 * that could name its own caller would make every authorization check downstream a formality.
 *
 * The authentication module (Phase 1) owns attaching `user`; this file only reads it, and it reads it
 * defensively so a shape change in the guard fails closed (no caller) instead of open.
 */

import { createParamDecorator, type ExecutionContext } from "@nestjs/common";
import { DomainError, USER_ROLES, type UserRole } from "@roadhelp/shared";
import type { Caller } from "./audit-log.service.js";

/** The shape the authentication guard attaches to the request. */
interface RequestUser {
  readonly userId?: unknown;
  readonly role?: unknown;
}

function isUserRole(value: unknown): value is UserRole {
  return typeof value === "string" && (USER_ROLES as readonly string[]).includes(value);
}

/**
 * Read a caller out of whatever the guard attached.
 *
 * Returns null for anything it cannot prove, including a well-formed-looking object with a role the
 * platform does not have. Null means "unauthenticated" and the service layer decides whether that is
 * fatal for the route: public search tolerates it, every write does not.
 */
export function readCaller(user: unknown): Caller | null {
  if (typeof user !== "object" || user === null) return null;
  const candidate = user as RequestUser;
  const userId = candidate.userId;
  const role = candidate.role;
  if (typeof userId !== "string" || userId.length === 0) return null;
  if (!isUserRole(role)) return null;
  return { userId, role };
}

/**
 * Everything about the request that identifies the caller.
 *
 * The transport's own view, never the client's word for it: the IP is Express's resolved remote
 * address and the user agent is the request header. Both are impossible to reconstruct after the fact,
 * so they are taken here or not at all (docs/SECURITY.md §3, R — Repudiation).
 */
export interface CallerRequest {
  readonly user?: unknown;
  readonly ip?: string | undefined;
  readonly headers?: Record<string, unknown> | undefined;
}

/**
 * Read a caller out of a request: the identity the guard attached, plus the transport's own record of
 * where the request came from.
 *
 * Those two extra fields are the difference between an audit row that says "this administrator
 * decided this" and one that says "this administrator decided this, from this address, with this
 * client". A reviewer found the columns NULL for every row; the extraction lives here so that is
 * fixed in one place for both modules.
 */
export function callerFromRequest(request: CallerRequest): Caller | null {
  const caller = readCaller(request.user);
  if (caller === null) return null;
  const userAgent = request.headers?.["user-agent"];
  return {
    userId: caller.userId,
    role: caller.role,
    ip: typeof request.ip === "string" && request.ip.length > 0 ? request.ip : null,
    userAgent: typeof userAgent === "string" && userAgent.length > 0 ? userAgent : null,
  };
}

/**
 * `@CurrentCaller()` — the authenticated caller, or null when the request carries none.
 *
 * Named `CurrentCaller` rather than `Caller` because `Caller` is already the type of the value it
 * produces (an interface imported from the audit service); one name for both would be a clever
 * collision that breaks every import site. The extraction itself is {@link callerFromRequest}, so it
 * can be tested without building a Nest request cycle.
 */
export const CurrentCaller = createParamDecorator(
  (_data: unknown, context: ExecutionContext): Caller | null => {
    const request = context.switchToHttp().getRequest<CallerRequest>();
    return callerFromRequest(request);
  },
);

/**
 * The caller a write route needs, or `unauthenticated`.
 *
 * `unauthenticated` is a distinct code from `forbidden` (docs/API-DESIGN.md §1): the first means
 * "the platform does not know who you are", the second means "the platform knows, and the answer is
 * no". Conflating them would either hide a missing token or leak that a resource exists.
 */
export function requireCaller(caller: Caller | null): Caller {
  if (caller === null) {
    throw new DomainError(
      "unauthenticated",
      "this action requires a signed-in user (Phase 1 authentication)",
    );
  }
  return caller;
}
