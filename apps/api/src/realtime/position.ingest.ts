/**
 * The ONE position ingest: throttling, precision, storage and the number to broadcast.
 *
 * Why one implementation, and one that also STORES: a provider app that pushes positions over the
 * socket and falls back to `POST /v1/providers/me/location` when the socket drops must not get two
 * different throttles — that is how a "throttled" endpoint quietly becomes an unthrottled one on the
 * fallback path (Phase 2 audit). The socket path used to broadcast without storing (KL-39): the room
 * saw a position the platform's own record did not have, and dispatch kept working from the older
 * stored one. `acceptPosition` is now the only way a position is accepted, and it writes the row the
 * broadcast describes.
 *
 * The window is per PROVIDER, not per socket: a provider who reconnects has not earned a fresh
 * budget, and a client that reconnects rapidly must not be able to publish a burst.
 */

import { Inject, Injectable } from "@nestjs/common";
import { PROVIDER_HELD_STATUSES } from "@roadhelp/shared";
import { PG_POOL } from "../app.tokens.js";

/** Position updates are throttled, so a slow connection cannot flood the room. */
export const POSITION_INTERVAL_MS = 5_000;

/** Decimals kept for a provider who is not carrying anyone: ~110 m. */
export const IDLE_PRECISION = 3;
/** Decimals kept while a provider holds a job: ~1 m, because the customer is watching them arrive. */
export const ACTIVE_PRECISION = 5;

/**
 * The precision a position may be stored and broadcast at.
 *
 * One implementation, because the two paths must not disagree: the HTTP route writes it and the
 * socket event broadcasts it, and a socket path that skipped the reduction could paint a more exact
 * position on the customer's map than the platform stores (found by the Phase 2 security audit).
 */
export function reducePrecision(
  position: { readonly lat: number; readonly lng: number },
  holding: boolean,
): { readonly lat: number; readonly lng: number } {
  const decimals = holding ? ACTIVE_PRECISION : IDLE_PRECISION;
  return {
    lat: Number(position.lat.toFixed(decimals)),
    lng: Number(position.lng.toFixed(decimals)),
  };
}

/** The subset of `pg.Pool` this ingest needs, so a test can hand it a recorder. */
export interface PositionWriter {
  query(text: string, values?: readonly unknown[]): Promise<{ rowCount: number | null }>;
}

export interface AcceptedPosition {
  readonly accepted: true;
  readonly position: { readonly lat: number; readonly lng: number };
  readonly precisionDecimals: number;
}

export interface RefusedPosition {
  readonly accepted: false;
}

@Injectable()
export class PositionIngest {
  private readonly lastAccepted = new Map<string, number>();

  constructor(@Inject(PG_POOL) private readonly pool: PositionWriter) {}

  /**
   * Accept, reduce, STORE and report one position — the only entry point the transports use.
   *
   * The order matters: throttled first (a burst never reaches the database), then the reduction, then
   * the write. The window is RESERVED before the await, because two transports (a socket event and
   * the HTTP fallback, or two sockets) can otherwise both pass `shouldAccept` before either records,
   * and one five-second window would produce two writes and two broadcasts. If the write fails, the
   * previous reservation is restored, so a retry can land immediately.
   *
   * `holding` is the caller's authoritative answer about the job, never the client's: the HTTP route
   * reads the accepted offer and the socket handler asks `holdingFor` before calling this.
   */
  async acceptPosition(
    providerId: string,
    position: { readonly lat: number; readonly lng: number },
    holding: boolean,
    now: number,
    writer: PositionWriter = this.pool,
  ): Promise<AcceptedPosition | RefusedPosition> {
    if (!this.shouldAccept(providerId, now)) return { accepted: false };
    const reduced = reducePrecision(position, holding);
    const previous = this.lastAccepted.get(providerId);
    this.record(providerId, now);
    try {
      await writer.query(
        `UPDATE providers
            SET last_position = ST_SetSRID(ST_MakePoint($2, $3), 4326)::geography,
                last_position_at = now()
          WHERE id = $1`,
        [providerId, reduced.lng, reduced.lat],
      );
    } catch (error) {
      if (previous === undefined) this.lastAccepted.delete(providerId);
      else this.lastAccepted.set(providerId, previous);
      throw error;
    }
    return {
      accepted: true,
      position: reduced,
      precisionDecimals: holding ? ACTIVE_PRECISION : IDLE_PRECISION,
    };
  }

  /**
   * True when this provider currently holds that request, according to the DATABASE.
   *
   * The socket handler must not trust its own idea of "the job is active": a request can end (DONE)
   * or be released between the room check and the position. Without this, a socket position after
   * the job was stored at the ACTIVE precision while the HTTP fallback stored it idle, and kept the
   * fine location after the customer stopped watching (Phase 5 review).
   */
  async holdingFor(providerId: string, requestId: string): Promise<boolean> {
    const result = await this.pool.query(
      `SELECT 1
         FROM offers o JOIN service_requests r ON r.id = o.request_id
        WHERE o.provider_id = $1 AND o.request_id = $2 AND o.status = 'ACCEPTED'
          AND r.status = ANY($3::request_status[])`,
      [providerId, requestId, [...PROVIDER_HELD_STATUSES]],
    );
    return (result.rowCount ?? 0) > 0;
  }

  /**
   * True when this position may be written and broadcast, given the provider's last accepted one.
   *
   * Throttled rather than dropped: the map still converges to the provider's real position, and a
   * burst of pings cannot flood the room the customer is watching.
   */
  shouldAccept(providerId: string, now: number): boolean {
    const last = this.lastAccepted.get(providerId);
    if (last === undefined) return true;
    return now - last >= POSITION_INTERVAL_MS;
  }

  /** Record that a position was accepted at `now`. */
  record(providerId: string, now: number): void {
    this.lastAccepted.set(providerId, now);
  }

  /** Forget a provider entirely (they went offline), so their next position is not throttled away. */
  forget(providerId: string): void {
    this.lastAccepted.delete(providerId);
  }
}
