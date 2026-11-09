/**
 * A clock is a port, not a global (ADR-0008).
 *
 * AGENTS.md: time-based tests must use an injected clock; never `Date.now()` in domain code, and
 * never `setTimeout` in a unit test. Algeria is UTC+1 year-round with no DST (`Africa/Algiers`), so
 * all stored timestamps are UTC and "night" is a local-hour window converted on input.
 */

import { OutOfRangeError } from "./errors.js";
export interface Clock {
  /** Current instant. */
  now(): Date;
  /** Current instant as whole seconds since the epoch. */
  unixSeconds(): number;
}

export const systemClock: Clock = {
  now: () => new Date(),
  unixSeconds: () => Math.floor(Date.now() / 1000),
};

/** A frozen clock, for tests and for replaying a dispute. */
export function fixedClock(at: Date | number): Clock {
  const target = typeof at === "number" ? new Date(at * 1000) : at;
  const seconds = Math.floor(target.getTime() / 1000);
  return {
    now: () => new Date(seconds * 1000),
    unixSeconds: () => seconds,
  };
}

/**
 * Local civil time in Algeria, as whole days/seconds since midnight.
 * Used for the night surcharge window; the window is configured in local Algerian hours.
 *
 * @param unixSeconds instant to convert
 * @param offsetSeconds fixed UTC offset in seconds (UTC+1 = 3600). Passed in, so no IANA database
 *                      dependency and no ambiguity about DST.
 */
export function algeriaLocalSecondsSinceMidnight(
  unixSeconds: number,
  offsetSeconds = 3600,
): { day: number; secondsSinceMidnight: number } {
  if (!Number.isSafeInteger(unixSeconds)) {
    throw new OutOfRangeError("unixSeconds must be a safe integer");
  }
  if (!Number.isSafeInteger(offsetSeconds) || Math.abs(offsetSeconds) > 86400) {
    throw new OutOfRangeError("offsetSeconds must be a safe integer between -86400 and 86400");
  }
  const local = unixSeconds + offsetSeconds;
  const days = Math.floor(local / 86400);
  const secondsSinceMidnight = local - days * 86400;
  return { day: days, secondsSinceMidnight };
}
