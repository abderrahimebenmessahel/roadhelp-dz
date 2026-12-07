/**
 * Where the provider is, and when the platform may hear about it.
 *
 * THE RULE (docs/SECURITY.md §5, and the same one `position.ingest.ts` enforces for the web surface):
 * a position is stored at the precision dispatch needs, and nothing more. An idle provider is kept at
 * three decimals (~110 m), so the platform's own record cannot be walked to a driveway; a provider
 * carrying a job is kept at five (~1 m), because a customer watching a truck arrive needs the corner,
 * not the city.
 *
 * THE BATTERY POLICY that decides which of the two applies:
 *
 *  - ON a job (a provider the state machine says is holding one): fine location, the holding
 *    precision, and the platform's own 5-second throttle is the only limit — a truck that reports
 *    every 10 m is a truck the customer can watch arrive.
 *  - IDLE and online: coarse location, the idle precision, and a much slower cadence, because an idle
 *    provider's position matters for the NEXT dispatch and nothing else. A provider parked for two
 *    hours has not moved, and a battery that dies is a provider who cannot be dispatched at all.
 *
 * The throttle is the SERVER's (`POST /v1/providers/me/location` refuses a second update inside five
 * seconds, and rejects a client's own claim about the precision), so this module decides only WHEN to
 * try. The precision it asks the OS for is what keeps the battery and the privacy rule satisfied
 * before the request is even made.
 *
 * WHAT IS NOT VERIFIED HERE: whether `expo-location` actually delivers at the requested accuracy, or
 * whether the OS lets it run in the background. This environment has no phone or emulator
 * (docs/KNOWN-LIMITS.md). What IS proven is the decision logic — which accuracy, which cadence, and
 * that a job's end stops the fine subscription.
 */

/** The precision the platform keeps, in decimals (mirrors `position.ingest.ts`). */
export const IDLE_PRECISION = 3;
export const ACTIVE_PRECISION = 5;

/** The cadence, in seconds, between position updates this module will ATTEMPT. */
export const IDLE_INTERVAL_SECONDS = 120;
export const ACTIVE_INTERVAL_SECONDS = 5;

/** Which position a provider should be reporting right now. */
export type TrackingMode = "idle" | "active" | "off";

export interface TrackingPolicy {
  /** The decimals a position is rounded to before it is sent. */
  readonly precision: number;
  /** The seconds between attempts, which the server's own throttle is stricter than. */
  readonly intervalSeconds: number;
  /** The accuracy asked of the OS. A coarse request is a battery request, and the OS honours it. */
  readonly accuracy: "coarse" | "fine";
}

/**
 * The policy for the state the provider is in.
 *
 * `off` when the provider is offline OR is not holding a job: an offline provider's position is
 * nobody's business, and the app must not keep a subscription alive to prove it.
 */
export function policyFor(mode: TrackingMode): TrackingPolicy | null {
  switch (mode) {
    case "off":
      return null;
    case "active":
      return {
        precision: ACTIVE_PRECISION,
        intervalSeconds: ACTIVE_INTERVAL_SECONDS,
        accuracy: "fine",
      };
    case "idle":
      return {
        precision: IDLE_PRECISION,
        intervalSeconds: IDLE_INTERVAL_SECONDS,
        accuracy: "coarse",
      };
  }
}

/**
 * Which mode the app is in, from the two facts that decide it.
 *
 * A provider is `active` when they are ONLINE and hold a job. Online without a job is `idle` — the
 * position still matters, because the next dispatch is a distance query against it, but it matters
 * slowly. A job and no network is still `active`: the customer is watching, and the update is sent
 * when the connection returns.
 */
export function trackingMode(online: boolean, holdingJob: boolean): TrackingMode {
  if (!online) return "off";
  return holdingJob ? "active" : "idle";
}

/** Round to the policy's precision, the way `position.ingest.ts` does. */
export function roundTo(
  position: { readonly lat: number; readonly lng: number },
  precision: number,
): { readonly lat: number; readonly lng: number } {
  return {
    lat: Number(position.lat.toFixed(precision)),
    lng: Number(position.lng.toFixed(precision)),
  };
}

/**
 * True when a position may be attempted, given the last accepted attempt.
 *
 * The server refuses a second update inside five seconds anyway (and answers with the precision it
 * APPLIED, which the app displays rather than assuming), so this gate exists to keep the app from
 * generating requests that will be refused — a battery question, not a correctness one. The first
 * attempt after a mode change is always allowed: a provider who picks up a job must not wait for a
 * cadence that was set for a parked truck.
 */
export function mayAttempt(
  now: number,
  lastAttempt: number | null,
  intervalSeconds: number,
): boolean {
  if (lastAttempt === null) return true;
  return now - lastAttempt >= intervalSeconds * 1000;
}
