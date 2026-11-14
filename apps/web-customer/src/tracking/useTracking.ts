/**
 * Live tracking, over the existing realtime gateway (ADR-0006).
 *
 * The rule this file enforces: THE DATABASE IS THE TRUTH, THE STREAM IS A HINT. A socket delivers "at
 * most once" across a reconnect (docs/ARCHITECTURE.md §Realtime), so on every (re)connect the client
 * re-reads `GET /v1/requests/:id` and the stream only ever moves a marker between those reads. If
 * the stream says a provider is 2 km away and the database says the request was cancelled, the
 * database wins.
 *
 * The socket authenticates in the handshake with the same access token the REST API accepts
 * (apps/api/src/realtime/socket-auth.ts), and joins only the rooms the server authorises — a client
 * cannot name a request it does not own.
 */

import { useEffect, useRef, useState } from "react";
import { io, type Socket } from "socket.io-client";
import type { GeoPoint, ProviderPosition } from "../api/client.js";
import { API_BASE_URL } from "../api/client.js";

export type RequestPhase = "searching" | "accepted" | "cancelled" | "done" | "unknown";

export interface TrackingState {
  readonly phase: RequestPhase;
  readonly providerPosition: GeoPoint | null;
  readonly etaSeconds: number | null;
  readonly lastEvent: string | null;
  /** True while the socket is connected; false means "re-syncing from the API". */
  readonly live: boolean;
}

/** Where the socket lives: the API's origin, without the /v1 path. */
function socketUrl(): string {
  return API_BASE_URL.replace(/\/v1\/?$/, "");
}

/**
 * How often the authoritative state is re-read while a driver watches a job.
 *
 * The stream is a HINT and delivers at most once, so a change that arrives while the socket is
 * between connections — or that a phone's network drops — would otherwise never reach the screen:
 * the customer would keep reading "we are looking for a mechanic" while the job sat ACCEPTED. A
 * re-read from the database is what makes the hint safe to rely on.
 */
const RESYNC_INTERVAL_MS = 15_000;

/**
 * Subscribe to one request's live state.
 *
 * `onSync` re-reads the request from the API — the only place the authoritative state lives — and
 * RETURNS the status it found, so the hook can carry that forward as the phase. It is called on every
 * connect, every reconnect, and on the interval below. A callback that merely re-reads would leave
 * the phase stuck on whatever the last socket frame said, which is exactly the failure this return
 * value closes: a missed status change has to be visible without a reconnect.
 *
 * `onStatusChange` is called with the new status when the stream says the request moved. The caller
 * re-reads the row; the hook itself only ever carries the status forward as a hint, so a screen that
 * shows a rating form the moment a job is DONE gets it from the database rather than from a socket
 * frame the client could have forged.
 */
export function useTracking(
  requestId: string | null,
  options: {
    readonly token?: string | null;
    readonly onSync?: () => Promise<string | null | void> | string | null | void;
    readonly onStatusChange?: (status: string) => void;
  } = {},
): TrackingState & { readonly socket: Socket | null } {
  const [state, setState] = useState<TrackingState>({
    phase: "unknown",
    providerPosition: null,
    etaSeconds: null,
    lastEvent: null,
    live: false,
  });
  const socketRef = useRef<Socket | null>(null);
  const onSync = options.onSync;

  /**
   * Re-read the authoritative state and carry its status forward.
   *
   * The callback is awaited rather than assumed synchronous: the read it does is a network call.
   */
  const resyncFromSource = (): void => {
    void (async () => {
      const read = await onSync?.();
      if (typeof read === "string") {
        setState((previous) => ({ ...previous, phase: phaseOf(read) }));
      }
    })();
  };

  useEffect(() => {
    if (requestId === null) return;

    const socket = io(socketUrl(), {
      transports: ["websocket", "polling"],
      // The handshake carries the same bearer token the REST API accepts; without it the gateway
      // refuses the connection (fail closed, apps/api/src/realtime/socket-auth.ts). The spread is
      // what keeps `auth` absent (rather than explicitly undefined) when there is no token yet,
      // which `exactOptionalPropertyTypes` requires of socket.io's own options.
      ...(options.token === null || options.token === undefined
        ? {}
        : { auth: { token: options.token } }),
      reconnectionDelay: 1_000,
      reconnectionDelayMax: 10_000,
    });
    socketRef.current = socket;

    socket.on("connect", () => {
      setState((previous) => ({ ...previous, live: true }));
      socket.emit("rooms.join", { requestId });
      // A reconnect is a hole in the stream: refill it from the database, not from memory.
      resyncFromSource();
    });
    socket.on("disconnect", () => {
      setState((previous) => ({ ...previous, live: false }));
    });

    socket.on("status.changed", (payload: { to: string }) => {
      setState((previous) => ({
        ...previous,
        phase: phaseOf(payload.to),
        lastEvent: `status:${payload.to}`,
      }));
      // The status is the one thing the screen must not take on trust: a rating form that appears
      // for a request that is not actually DONE invites the customer to rate a job that never
      // happened, so the caller re-reads the row before showing anything new.
      options.onStatusChange?.(payload.to);
    });

    socket.on("provider.position", (payload: ProviderPosition) => {
      setState((previous) => ({
        ...previous,
        providerPosition: { lat: payload.lat, lng: payload.lng },
        lastEvent: `position:${payload.at}`,
      }));
    });

    socket.on("eta.updated", (payload: { etaSeconds: number }) => {
      setState((previous) => ({ ...previous, etaSeconds: payload.etaSeconds }));
    });

    // The stream's fallback: a re-read on a timer, so a delivered-once event the socket never saw
    // still reaches the screen. It is a plain interval, not a retry of the join: the socket stays
    // the fast path and this is only what catches what it missed.
    const resyncTimer = setInterval(resyncFromSource, RESYNC_INTERVAL_MS);

    return () => {
      clearInterval(resyncTimer);
      socket.removeAllListeners();
      socket.disconnect();
      socketRef.current = null;
    };
    // The token and the sync callback are read at mount: a new request id is a new subscription.
  }, [requestId]);

  return { ...state, socket: socketRef.current };
}

/** Map a request status to what the customer's screen should show. */
export function phaseOf(status: string): RequestPhase {
  if (status === "SEARCHING" || status === "OFFERED") return "searching";
  if (status === "ACCEPTED" || status === "EN_ROUTE" || status === "ARRIVED") return "accepted";
  if (status === "CANCELLED") return "cancelled";
  if (status === "DONE" || status === "RESOLVED") return "done";
  return "unknown";
}

/** An SMS link that works with no network at all (AGENTS.md §6). */
export function smsLink(body: string): string {
  return `sms:?body=${encodeURIComponent(body)}`;
}
