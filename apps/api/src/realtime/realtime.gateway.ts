/**
 * The realtime gateway (ADR-0006: Socket.IO, not SSE).
 *
 * Why Socket.IO: on Algerian 3G the reconnection and the long-polling fallback matter more than the
 * protocol's purity, and that behaviour is the product requirement rather than a preference.
 *
 * Two rules this file enforces:
 *
 *  1. **A client can only join a room it is authorised for.** The room name is never trusted from the
 *     client alone: `request:{id}` is joined only after the caller is the request's customer, the
 *     provider holding it, or an admin. Otherwise anyone who guesses a request uuid could watch a
 *     stranded driver move.
 *  2. **A reconnect re-syncs from the database rather than trusting the stream.** A socket delivers
 *     "at most once" across a reconnect; the request's authoritative state is always `GET
 *     /v1/requests/:id`.
 */

import { Logger, type OnModuleDestroy } from "@nestjs/common";
import {
  WebSocketGateway,
  WebSocketServer,
  SubscribeMessage,
  type OnGatewayConnection,
} from "@nestjs/websockets";
import type { Server, Socket } from "socket.io";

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

/** Position updates are throttled, so a slow connection cannot be flooded. */
export const POSITION_INTERVAL_MS = 5_000;

export interface AuthorizationContext {
  /** True when the caller may join `request:{id}`. */
  canWatchRequest(requestId: string, socket: Socket): boolean;
  canWatchProvider(providerId: string, socket: Socket): boolean;
  canWatchAdmin(socket: Socket): boolean;
}

@WebSocketGateway({ cors: { origin: true, credentials: true } })
export class RealtimeGateway implements OnGatewayConnection, OnModuleDestroy {
  /**
   * Assigned by the @WebSocketServer() decorator when Nest boots the gateway. Optional here because a
   * unit test constructs the class directly, and a method that emits must degrade rather than throw
   * when there is nothing to emit through.
   */
  @WebSocketServer()
  server?: Server;

  private readonly logger = new Logger(RealtimeGateway.name);

  constructor(private readonly authz: AuthorizationContext) {}

  handleConnection(socket: Socket): void {
    this.logger.debug(`socket connected: ${socket.id}`);
  }

  /**
   * Join the room for a request. The check happens here, server-side, on every join — not once at
   * authentication time, because the caller's relationship to the request can change.
   */
  @SubscribeMessage("rooms.join")
  async onJoin(
    socket: Socket,
    payload: { requestId?: string; providerId?: string },
  ): Promise<void> {
    const rooms: string[] = [];

    if (
      typeof payload.requestId === "string" &&
      this.authz.canWatchRequest(payload.requestId, socket)
    ) {
      rooms.push(`request:${payload.requestId}`);
    }
    if (
      typeof payload.providerId === "string" &&
      this.authz.canWatchProvider(payload.providerId, socket)
    ) {
      rooms.push(`provider:${payload.providerId}`);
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
  async onLeave(socket: Socket, payload: { room?: string }): Promise<void> {
    if (typeof payload.room !== "string") return;
    // A client may only leave a room it is already in, which socket.io enforces.
    await socket.leave(payload.room);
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
   * Position updates are throttled rather than dropped, so the customer's map still converges to the
   * provider's real position and a burst of pings cannot flood the room.
   */
  shouldAcceptPosition(lastAcceptedAt: number | null, now: number): boolean {
    if (lastAcceptedAt === null) return true;
    return now - lastAcceptedAt >= POSITION_INTERVAL_MS;
  }

  onModuleDestroy(): void {
    void this.server?.close();
  }
}
