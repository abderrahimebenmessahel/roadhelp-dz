/**
 * The realtime gateway (ADR-0006: Socket.IO, not SSE).
 *
 * Why Socket.IO: on Algerian 3G the reconnection and the long-polling fallback matter more than the
 * protocol's purity, and that behaviour is the product requirement rather than a preference.
 *
 * Four rules this file enforces:
 *
 *  1. **A client can only join a room it is authorised for.** The room name is never trusted from the
 *     client alone: `request:{id}` is joined only after the caller is the request's customer, the
 *     provider holding it, or an admin. Otherwise anyone who guesses a request uuid could watch a
 *     stranded driver move.
 *  2. **A connection has no rooms until the handshake is authenticated.** The middleware in
 *     `socket-auth.ts` verifies the access token and attaches the principal; `onJoin` reads only
 *     that, so a socket without a valid token can join nothing at all.
 *  3. **A reconnect re-syncs from the database rather than trusting the stream.** A socket delivers
 *     "at most once" across a reconnect; the request's authoritative state is always `GET
 *     /v1/requests/:id`, which is what the client is told to call.
 *  4. **A payload is validated at the boundary** (AGENTS.md §2.7), exactly as an HTTP body is: a
 *     malformed `rooms.join` is ignored, not turned into a room name.
 */

import { Inject, Logger, type OnModuleDestroy } from "@nestjs/common";
import {
  WebSocketGateway,
  WebSocketServer,
  SubscribeMessage,
  type OnGatewayConnection,
  type OnGatewayInit,
} from "@nestjs/websockets";
import type { Server, Socket } from "socket.io";
import { z } from "zod";
import { allowedSocketOrigins } from "../config/cors.js";
import type { AuthorizationContext, SocketAuthenticator } from "./socket-auth.js";
import { JwtSocketAuthenticator, SocketAuthorizationContext, principalOf } from "./socket-auth.js";
import { POSITION_INTERVAL_MS, PositionIngest } from "./position.ingest.js";

export interface RealtimeEvents {
  "status.changed": { requestId: string; to: string; at: string };
  "provider.position": {
    requestId: string;
    providerId: string;
    lat: number;
    lng: number;
    at: string;
  };
  "eta.updated": { requestId: string; etaSeconds: number };
  "price.cap.applied": { requestId: string; tariffVersion: number };
  "offer.received": { providerId: string; offerId: string; requestId: string; expiresAt: string };
  "offer.expired": { providerId: string; offerId: string };
  /** A proposal was created, withdrawn or expired: the customer re-reads the list. */
  "proposals.changed": { requestId: string; at: string };
  /** This provider's proposal became the job. */
  "offer.selected": { offerId: string; requestId: string; priceMinor: number };
  "job.cancelled": { requestId: string; by: string };
}

export type RealtimeEventName = keyof RealtimeEvents;

/** The cheapest gate: one position event per second per socket, BEFORE any database read. */
const SOCKET_POSITION_MIN_MS = 1_000;

/** The join payload, validated at the boundary. Unknown fields are dropped, not joined. */
const JoinSchema = z.object({
  requestId: z.string().uuid().optional(),
  providerId: z.string().uuid().optional(),
});

const LeaveSchema = z.object({ room: z.string().max(100).optional() });

/** A position event, validated before it is broadcast: the room name is never client-supplied. */
const PositionEvent = z.object({
  requestId: z.string().uuid(),
  providerId: z.string().uuid(),
  lat: z.number().min(-90).max(90),
  lng: z.number().min(-180).max(180),
});

@WebSocketGateway({
  // PORT 0 MEANS "USE THE APPLICATION'S OWN HTTP SERVER", and it is load-bearing. Without it Nest
  // hands the gateway no port, the platform-socket.io adapter reads that as "port undefined" rather
  // than "port 0", and it opens a SECOND server of its own — on port 80, which a non-root container
  // user cannot bind. The gateway then never comes up: `/socket.io/` is a 404 from Express, a
  // customer's tracking screen says "no network" forever, and nothing in the log says why.
  port: 0,
  // Reflecting any origin with credentials enabled would let a malicious page open a socket with the
  // user's cookies, so the allowlist is the configuration surface (docs/SECURITY.md §3, CORS).
  cors: {
    origin: (
      origin: string | undefined,
      callback: (error: Error | null, allow?: boolean) => void,
    ) => {
      // A socket with no Origin header is a native client (the provider app), which is allowed: the
      // bearer token in its handshake is what authenticates it.
      if (origin === undefined || allowedSocketOrigins().includes(origin)) {
        callback(null, true);
        return;
      }
      callback(null, false);
    },
    credentials: true,
  },
})
export class RealtimeGateway implements OnGatewayConnection, OnGatewayInit, OnModuleDestroy {
  /**
   * Assigned by the @WebSocketServer() decorator when Nest boots the gateway. Optional here because a
   * unit test constructs the class directly, and a method that emits must degrade rather than throw
   * when there is nothing to emit through.
   */
  @WebSocketServer()
  server?: Server;

  private readonly logger = new Logger(RealtimeGateway.name);

  /**
   * Rooms this socket was already authorised for, so a join storm costs one query per pair.
   *
   * The cache is per socket and cleared when the socket leaves (a client that leaves and rejoins
   * re-proves), which bounds the work a single connection can cause without weakening the check on a
   * fresh socket (found by the Phase 2 security audit: every `rooms.join` ran two `count(*)`).
   */
  private readonly authorised = new WeakMap<Socket, ReadonlySet<string>>();

  /**
   * The three things the gateway needs, each injected by an EXPLICIT token.
   *
   * A gate must be a Nest provider for its lifecycle hooks (`afterInit`, `handleConnection`) to run
   * at all, and this module previously provided it through a `useFactory` — which constructs the
   * class as a plain object and leaves Nest's WebSocketsController nothing to bind: no socket
   * server, no `/socket.io/` route, and a driver's tracking screen stuck on "no network" while the
   * application reported a clean boot. The tokens are explicit because the repo's test runner emits
   * no `design:paramtypes` (the same reason every service in this API names its tokens).
   */
  constructor(
    @Inject(SocketAuthorizationContext) private readonly authz: AuthorizationContext,
    @Inject(JwtSocketAuthenticator) private readonly authenticator: SocketAuthenticator,
    @Inject(PositionIngest) private readonly positions: PositionIngest,
  ) {}

  /**
   * Authenticate the connection, or drop it.
   *
   * Authentication happens HERE rather than in an `io.use` middleware because a middleware that
   * needs the Nest container's services has to be installed by a custom adapter, and a second
   * adapter is a second Socket.IO server waiting to happen. Dropping the socket is the documented
   * socket.io way to refuse a connection, and it is what the client's `connect_error` sees.
   */
  /**
   * The gateway is up, and it is up ON THE APPLICATION'S PORT — which is the one thing an operator
   * needs to be able to see. A gateway that silently opened its own server (or, worse, one that
   * failed to open anything) is a customer whose tracking screen says "no network" forever while the
   * server reports a clean boot. This line is the evidence either way.
   */
  afterInit(server: Server): void {
    const address = server.httpServer.address();
    this.logger.log(
      `realtime gateway serving on ${
        typeof address === "object" && address !== null
          ? String(address.port)
          : "the application's port"
      }`,
    );
  }

  async handleConnection(socket: Socket): Promise<void> {
    try {
      const principal = await this.authenticator.authenticate(socket);
      (socket.data as { user?: unknown }).user = principal;
      this.logger.debug(`socket connected: ${socket.id}`);
    } catch (error) {
      // The message the client sees is the generic one the verifier chose; nothing about WHY the
      // token failed is written here.
      this.logger.debug(
        `socket ${socket.id} was refused: ${error instanceof Error ? error.message : String(error)}`,
      );
      socket.disconnect(true);
    }
  }

  /**
   * Join the rooms the caller may watch.
   *
   * The check happens here, server-side, on every join — not once at authentication time — because
   * the caller's relationship to a request changes (they were offered it, then someone else won).
   */
  @SubscribeMessage("rooms.join")
  async onJoin(socket: Socket, payload: unknown): Promise<void> {
    const parsed = JoinSchema.safeParse(payload);
    if (!parsed.success) {
      // A malformed join is ignored rather than rejected loudly: a client that sends garbage gets no
      // rooms, and nothing about the room structure is revealed in the error.
      this.logger.debug(`socket ${socket.id} sent a malformed rooms.join`);
      return;
    }

    const { requestId, providerId } = parsed.data;
    const rooms: string[] = [];

    // Every check is awaited, because each one may read the database: whether a caller may watch a
    // request is a question about that request, not about the socket's own claim. The result is cached
    // per (socket, room), so a client asking twice pays for one query.
    if (
      requestId !== undefined &&
      (await this.mayWatch(`request:${requestId}`, socket, () =>
        this.authz.canWatchRequest(requestId, socket),
      ))
    ) {
      rooms.push(`request:${requestId}`);
    }
    if (
      providerId !== undefined &&
      (await this.mayWatch(`provider:${providerId}`, socket, () =>
        this.authz.canWatchProvider(providerId, socket),
      ))
    ) {
      rooms.push(`provider:${providerId}`);
    }
    if (this.authz.canWatchAdmin(socket)) {
      rooms.push("admin:live");
    }

    if (rooms.length > 0) {
      const granted = this.authorised.get(socket) ?? new Set<string>();
      for (const room of rooms) (granted as Set<string>).add(room);
      this.authorised.set(socket, granted);
    }

    for (const room of rooms) {
      await socket.join(room);
      this.logger.debug(`socket ${socket.id} joined ${room}`);
    }
  }

  /** An authorisation answer, memoised per socket and room until that room is left. */
  private async mayWatch(
    room: string,
    socket: Socket,
    ask: () => Promise<boolean>,
  ): Promise<boolean> {
    if ((this.authorised.get(socket) ?? new Set<string>()).has(room)) return true;
    const allowed = await ask();
    if (!allowed) return false;
    const granted = new Set(this.authorised.get(socket) ?? []);
    granted.add(room);
    this.authorised.set(socket, granted);
    return true;
  }

  /** Leave a room, so a stale subscription does not outlive the job. */
  @SubscribeMessage("rooms.leave")
  async onLeave(socket: Socket, payload: unknown): Promise<void> {
    const parsed = LeaveSchema.safeParse(payload);
    // A client may only leave a room it is already in, which socket.io enforces.
    if (parsed.success && parsed.data.room !== undefined) {
      // Dropping the memoised answer too: a room that is left and rejoined must be re-proved, because
      // the caller's relationship to it may have changed while they were out.
      const granted = this.authorised.get(socket);
      if (granted !== undefined) {
        const remaining = new Set(granted);
        remaining.delete(parsed.data.room);
        this.authorised.set(socket, remaining);
      }
      await socket.leave(parsed.data.room);
    }
  }

  /**
   * Evict one user's sockets from a request room, because their right to watch it has ended.
   *
   * Joining is authorised once, but the relationship is not static: a provider who releases a job (or
   * is suspended) must stop receiving the replacement provider's live position. Socket.IO's public
   * API has no "remove this user from the room", so this walks the room's sockets and leaves the ones
   * whose handshake principal matches. The memoised join answer is dropped too, or a rejoin would be
   * granted from the cache without asking the database again (Phase 5 security audit, HIGH).
   *
   * Synchronous and best-effort: the HTTP transaction that ended the relationship has already
   * committed, and a gateway that is not attached (a unit test, a boot race) has nothing to evict.
   */
  evictUserFromRoom(userId: string, requestId: string): void {
    const room = `request:${requestId}`;
    const members = this.server?.sockets.adapter.rooms.get(room);
    if (members === undefined) return;
    for (const socketId of members) {
      const socket = this.server?.sockets.sockets.get(socketId);
      const principal = (socket?.data as { user?: { userId?: string } } | undefined)?.user;
      if (socket === undefined || principal?.userId !== userId) continue;
      const granted = this.authorised.get(socket);
      if (granted !== undefined) {
        const remaining = new Set(granted);
        remaining.delete(room);
        this.authorised.set(socket, remaining);
      }
      void socket.leave(room);
      this.logger.debug(`socket ${socket.id} evicted from ${room}`);
    }
  }

  /**
   * A provider's position, pushed over the socket when the socket is the fastest path.
   *
   * The socket path now goes through the SAME ingest as the HTTP fallback (`PositionIngest`): it
   * throttles, reduces, STORES `providers.last_position` and only then broadcasts. This handler adds
   * the two things only the socket can decide — the caller must be the PROVIDER that owns the row and
   * must still hold the request — and refuses a position for a finished or released job rather than
   * storing it at the active precision.
   */
  @SubscribeMessage("provider.position")
  async onPosition(socket: Socket, payload: unknown): Promise<void> {
    const parsed = PositionEvent.safeParse(payload);
    if (!parsed.success) return;

    // The cheapest gate FIRST, before any await: every event below costs a provider lookup, a
    // request/offer join and a holding join, and socket events never pass through the HTTP
    // rate-limit guard. A per-socket one-second floor bounds that work for a client that floods
    // (Phase 5 security audit, MEDIUM). The five-second ingest window still decides what is stored.
    const data = socket.data as { lastPositionAt?: number };
    const now = Date.now();
    if (data.lastPositionAt !== undefined && now - data.lastPositionAt < SOCKET_POSITION_MIN_MS) {
      return;
    }
    data.lastPositionAt = now;

    const { requestId, providerId, lat, lng } = parsed.data;
    // Only a PROVIDER may report a position. `canWatchProvider` returns true for an administrator
    // without checking ownership (that is what "watch" means), and letting staff through here would
    // let an admin token move somebody else's marker (KL-39's sibling).
    const principal = principalOf(socket);
    if (principal === null || principal.role !== "PROVIDER") return;
    if (!(await this.authz.canWatchProvider(providerId, socket))) return;
    if (!(await this.authz.canWatchRequest(requestId, socket))) return;

    // THE ONE INGEST (KL-39): the socket path now STORES the position it broadcasts, with the same
    // five-second window and the same five-decimal active precision as the HTTP fallback. Before
    // this, the room saw a position `providers.last_position` never held, and dispatch kept working
    // from the older stored one.
    try {
      // The DATABASE answers whether the job is still held; the room check above is only a permission.
      // A finished or released job must store at the idle precision and must not broadcast as active.
      if (!(await this.positions.holdingFor(providerId, requestId))) return;
      const accepted = await this.positions.acceptPosition(providerId, { lat, lng }, true, now);
      if (!accepted.accepted) return;
      this.emitToRequest(requestId, "provider.position", {
        requestId,
        providerId,
        lat: accepted.position.lat,
        lng: accepted.position.lng,
        at: new Date().toISOString(),
      });
    } catch (error) {
      // A database failure must not become a broadcast: the emit describes a stored position.
      this.logger.warn(
        `position from provider ${providerId} was not stored or broadcast: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
  }

  /** Emit to one request's room. Unknown rooms simply have no listeners. */
  emitToRequest<K extends RealtimeEventName>(
    requestId: string,
    event: K,
    payload: RealtimeEvents[K],
  ): void {
    this.logger.debug(
      `emit ${event} to request ${requestId}${this.server === undefined ? " (no server)" : ""}`,
    );
    this.server?.to(`request:${requestId}`).emit(event, payload);
  }

  emitToProvider<K extends RealtimeEventName>(
    providerId: string,
    event: K,
    payload: RealtimeEvents[K],
  ): void {
    this.server?.to(`provider:${providerId}`).emit(event, payload);
  }

  emitToAdmin<K extends RealtimeEventName>(event: K, payload: RealtimeEvents[K]): void {
    this.server?.to("admin:live").emit(event, payload);
  }

  /**
   * Emit an offer to a provider.
   *
   * Separate from `emitToProvider` so a call site cannot accidentally use a generic emit for the
   * offer that starts a provider's clock.
   */
  emitOffer(payload: Extract<RealtimeEvents["offer.received"], object>): void {
    this.emitToProvider(payload.providerId, "offer.received", payload);
  }

  onModuleDestroy(): void {
    void this.server?.close();
  }
}

export { POSITION_INTERVAL_MS };
