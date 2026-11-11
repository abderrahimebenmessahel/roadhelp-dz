/**
 * Position throttling, shared by the socket handler and the HTTP ingest path.
 *
 * Why one implementation: a provider app that pushes positions over the socket and falls back to
 * `POST /v1/providers/me/location` when the socket drops must not get two different throttles —
 * that is how a "throttled" endpoint quietly becomes an unthrottled one on the fallback path.
 *
 * The window is per PROVIDER, not per socket: a provider who reconnects has not earned a fresh
 * budget, and a client that reconnects rapidly must not be able to publish a burst.
 */

import { Injectable } from "@nestjs/common";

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

@Injectable()
export class PositionIngest {
  private readonly lastAccepted = new Map<string, number>();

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
