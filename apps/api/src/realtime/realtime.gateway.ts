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

import { Logger, type OnModuleDestroy } from "@nestjs/common";
import {
  WebSocketGateway,
  WebSocketServer,
  SubscribeMessage,
  type OnGatewayConnection,
} from "@nestjs/websockets";
import type { Server, Socket } from "socket.io";
import { z } from "zod";
import { allowedSocketOrigins } from "../config/cors.js";
import type { AuthorizationContext, SocketAuthenticator } from "./socket-auth.js";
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
  "job.cancelled": { requestId: string; by: string };
}

export type RealtimeEventName = keyof RealtimeEvents;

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
export class RealtimeGateway implements OnGatewayConnection, OnModuleDestroy {
  /**
   * Assigned by the @WebSocketServer() decorator when Nest boots the gateway. Optional here because a
   * unit test constructs the class directly, and a method that emits must degrade rather than throw
   * when there is nothing to emit through.
   */
  @WebSocketServer()
  server?: Server;

  private readonly logger = new Logger(RealtimeGateway.name);

  constructor(
    private readonly authz: AuthorizationContext,
    private readonly authenticator: SocketAuthenticator,
    private readonly positions: PositionIngest = new PositionIngest(),
  ) {}

  /**
   * Authenticate the connection, or drop it.
   *
   * Authentication happens HERE rather than in an `io.use` middleware because a middleware that
   * needs the Nest container's services has to be installed by a custom adapter, and a second
   * adapter is a second Socket.IO server waiting to happen. Dropping the socket is the documented
   * socket.io way to refuse a connection, and it is what the client's `connect_error` sees.
   */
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
    // request is a question about that request, not about the socket's own claim.
    if (requestId !== undefined && (await this.authz.canWatchRequest(requestId, socket))) {
      rooms.push(`request:${requestId}`);
    }
    if (providerId !== undefined && (await this.authz.canWatchProvider(providerId, socket))) {
      rooms.push(`provider:${providerId}`);
    }
    if (this.authz.canWatchAdmin(socket)) {
      rooms.push("admin:live");
    }

    for (const room of rooms) {
      await socket.join(room);
      this.logger.debug(`socket ${socket.id} joined ${room}`);
    }
  }

  /** Leave a room, so a stale subscription does not outlive the job. */
  @SubscribeMessage("rooms.leave")
  async onLeave(socket: Socket, payload: unknown): Promise<void> {
    const parsed = LeaveSchema.safeParse(payload);
    // A client may only leave a room it is already in, which socket.io enforces.
    if (parsed.success && parsed.data.room !== undefined) {
      await socket.leave(parsed.data.room);
    }
  }

  /**
   * A provider's position, pushed over the socket when the socket is the fastest path.
   *
   * The write to `providers.last_position` is the HTTP route's job (`POST /v1/providers/me/location`
   * is the single ingest path); this handler only broadcasts, and only to a request room the caller
   * is already authorised for. Throttling is shared with the HTTP path through `PositionIngest`, so
   * the fallback cannot be the unthrottled path.
   */
  @SubscribeMessage("provider.position")
  async onPosition(socket: Socket, payload: unknown): Promise<void> {
    const parsed = PositionEvent.safeParse(payload);
    if (!parsed.success) return;

    const { requestId, providerId, lat, lng } = parsed.data;
    if (!(await this.authz.canWatchProvider(providerId, socket))) return;
    if (!(await this.authz.canWatchRequest(requestId, socket))) return;
    if (!this.positions.shouldAccept(providerId, Date.now())) return;

    this.positions.record(providerId, Date.now());
    this.emitToRequest(requestId, "provider.position", {
      requestId,
      providerId,
      lat,
      lng,
      at: new Date().toISOString(),
    });
  }

  /** Emit to one request's room. Unknown rooms simply have no listeners. */
  emitToRequest<K extends RealtimeEventName>(
    requestId: string,
    event: K,
    payload: RealtimeEvents[K],
  ): void {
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
