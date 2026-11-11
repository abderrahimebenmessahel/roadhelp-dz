/**
 * Socket.IO authentication and room authorization.
 *
 * Every socket is authenticated when it connects, with the same access token the REST API accepts
 * (ADR-0007): a connection that cannot prove who it is is dropped, so the gateway's `onJoin` only
 * ever authorises an identified caller — an anonymous socket can join nothing, including the admin
 * room.
 *
 * The authorization context answers three questions, and every one of them is answered from the
 * database rather than from anything the client sent:
 *
 *  - may this caller watch `request:{id}`? Yes if they are the request's customer, a provider holding
 *    an offer on that request, or an administrator.
 *  - may this caller watch `provider:{id}`? Yes only for their own provider row.
 *  - may this caller watch the admin room? Yes only for an administrator.
 *
 * A database outage returns false (fail closed) and logs loudly, because "we could not check" is not
 * "no" — and a reviewer must be able to tell the two apart in the log (AGENTS.md §2.8).
 */

import { Injectable, Logger } from "@nestjs/common";
import type { Socket } from "socket.io";
import { DomainError } from "@roadhelp/shared";
import type pg from "pg";
import type { AuthStore, UserRow } from "../auth/auth.store.js";
import type { TokenService } from "../auth/token.service.js";

/** The principal a verified handshake produces, stored on `socket.data.user`. */
export interface SocketPrincipal {
  readonly userId: string;
  readonly role: string;
}

/** The verifier the gateway asks about on every new connection. */
export interface SocketAuthenticator {
  /** Verify the connection's token, or throw (ADR-0007: every failure is the same generic failure). */
  authenticate(socket: Socket): Promise<SocketPrincipal>;
}

/** The account states that may open a socket. */
function isActive(status: string): boolean {
  return status === "ACTIVE";
}

function bearerToken(header: unknown): string | null {
  if (typeof header !== "string") return null;
  const match = /^Bearer\s+(.+)$/i.exec(header.trim());
  const token = match?.[1];
  return token !== undefined && token.length > 0 ? token : null;
}

/**
 * The production verifier: the same JWT verification and account lookup the REST guard performs.
 *
 * Deliberately constructed from the same services (TokenService, the identity store) rather than a
 * second copy of the rules, so a socket and a request agree about who is calling.
 */
export class JwtSocketAuthenticator implements SocketAuthenticator {
  private readonly logger = new Logger(JwtSocketAuthenticator.name);

  constructor(
    private readonly tokens: TokenService,
    private readonly store: AuthStore,
  ) {}

  async authenticate(socket: Socket): Promise<SocketPrincipal> {
    try {
      const handshake = socket.handshake.auth as { token?: unknown };
      const token =
        typeof handshake.token === "string" && handshake.token.length > 0
          ? handshake.token
          : bearerToken(socket.handshake.headers.authorization);
      if (token === null) {
        throw new DomainError("unauthenticated", "This socket requires an access token.");
      }

      const claims = await this.tokens.verifyAccessToken(token);
      const user = await this.loadUser(claims.sub);
      // The same fail-closed rule as AuthGuard: a token for a suspended or deleted account is a 401,
      // and the client is told to sign in again rather than being told it is suspended.
      if (user === null || !isActive(user.status)) {
        throw new DomainError("unauthenticated", "This session is no longer valid.");
      }
      return { userId: user.id, role: user.role };
    } catch (error) {
      // The specific reason is LOGGED, never returned: the caller drops the socket, so a client
      // observing a refused connection learns nothing about why — the same protection the REST
      // verifier gives by answering every failure with one message (AGENTS.md §2.8).
      this.logger.debug(
        `socket ${socket.id} was not authenticated: ${error instanceof Error ? error.message : String(error)}`,
      );
      throw error;
    }
  }

  /**
   * Load the account, or throw when the store is unreachable.
   *
   * A store outage is NOT "no account": it is a 503-shaped failure, and treating it as a denial
   * would make an outage look like an authorization decision.
   */
  private async loadUser(userId: string): Promise<UserRow | null> {
    try {
      return await this.store.findUserById(userId);
    } catch (error) {
      this.logger.error(
        `socket identity lookup failed for ${userId}: ${error instanceof Error ? error.message : String(error)}`,
      );
      throw new DomainError("integration_unavailable", "The identity store is unreachable.");
    }
  }
}

/** The room authorization the gateway asks about, on every join. */
export interface AuthorizationContext {
  /** True when the caller may join `request:{id}`. */
  canWatchRequest(requestId: string, socket: Socket): Promise<boolean>;
  /** True when the caller may join `provider:{id}`. */
  canWatchProvider(providerId: string, socket: Socket): Promise<boolean>;
  /** True when the caller may join the admin room. Synchronous: it reads the verified principal. */
  canWatchAdmin(socket: Socket): boolean;
}

/** The principal attached to a socket, or null when there is none. */
export function principalOf(socket: Socket): SocketPrincipal | null {
  const user = (socket.data as { user?: unknown }).user;
  if (typeof user !== "object" || user === null) return null;
  const candidate = user as { userId?: unknown; role?: unknown };
  if (typeof candidate.userId !== "string" || typeof candidate.role !== "string") return null;
  return { userId: candidate.userId, role: candidate.role };
}

/**
 * Who may watch a request's room.
 *
 * A provider qualifies only through the offer THEY WON: `status = 'ACCEPTED'`. Without that filter a
 * provider who declined, or whose offer expired, keeps read access to the winning provider's live
 * position and to the customer's timeline — which is precisely the "another provider sees a
 * competitor's position" threat `docs/SECURITY.md` §3-I names (found by the Phase 2 security audit).
 */
const REQUEST_ACCESS_SQL = `
  SELECT count(*)::int AS n FROM service_requests r
  WHERE r.id = $1
    AND (
      r.customer_id = $2
      OR EXISTS (SELECT 1 FROM offers o JOIN providers p ON p.id = o.provider_id
                  WHERE o.request_id = r.id
                    AND p.user_id = $2
                    AND o.status = 'ACCEPTED')
    )
`;

const PROVIDER_ACCESS_SQL = `SELECT count(*)::int AS n FROM providers WHERE id = $1 AND user_id = $2`;

/**
 * The roles that are administrators, in one place.
 *
 * Exported because the HTTP surface needs the same answer: a `SUPER_ADMIN` principal used to fall
 * through the request route's `role === "ADMIN"` comparison and get a 403 on its own route, while the
 * socket surface let it in (found by the Phase 2 security audit).
 */
export const ADMIN_ROLES: ReadonlySet<string> = new Set(["ADMIN", "SUPER_ADMIN"]);

/**
 * The production authorization context, backed by PostgreSQL.
 *
 * The pool is injected rather than opened here, so the API's single pool is the one that answers —
 * and a test can point it at a testcontainer without a module graph.
 */
@Injectable()
export class SocketAuthorizationContext implements AuthorizationContext {
  private readonly logger = new Logger(SocketAuthorizationContext.name);

  constructor(private readonly pool: pg.Pool) {}

  async canWatchRequest(requestId: string, socket: Socket): Promise<boolean> {
    const principal = principalOf(socket);
    if (principal === null) return false;
    // Administrators watch every request: that is the job (live map, dispute review).
    if (ADMIN_ROLES.has(principal.role)) return true;

    try {
      const result = await this.pool.query<{ n: number }>(REQUEST_ACCESS_SQL, [
        requestId,
        principal.userId,
      ]);
      return Number(result.rows[0]?.n ?? 0) > 0;
    } catch (error) {
      this.logger.error(
        `request room check failed for ${principal.userId}: ${error instanceof Error ? error.message : String(error)}`,
      );
      return false;
    }
  }

  async canWatchProvider(providerId: string, socket: Socket): Promise<boolean> {
    const principal = principalOf(socket);
    if (principal === null) return false;
    if (ADMIN_ROLES.has(principal.role)) return true;

    try {
      const result = await this.pool.query<{ n: number }>(PROVIDER_ACCESS_SQL, [
        providerId,
        principal.userId,
      ]);
      return Number(result.rows[0]?.n ?? 0) > 0;
    } catch (error) {
      this.logger.error(
        `provider room check failed for ${principal.userId}: ${error instanceof Error ? error.message : String(error)}`,
      );
      return false;
    }
  }

  canWatchAdmin(socket: Socket): boolean {
    const principal = principalOf(socket);
    return principal !== null && ADMIN_ROLES.has(principal.role);
  }
}
