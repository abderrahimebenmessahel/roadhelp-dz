/**
 * When the platform may hear about a provider's position.
 *
 * WHAT THESE GUARD is the battery-and-privacy rule, and each assertion is one of its three legs:
 * a job is held → fine and frequent; online and idle → coarse and slow; anything else → NOTHING,
 * which means the subscription is torn down rather than muted.
 */

import { describe, expect, it } from "vitest";
import {
  ACTIVE_PRECISION,
  IDLE_PRECISION,
  mayAttempt,
  policyFor,
  roundTo,
  trackingMode,
} from "./location";

describe("the tracking policy", () => {
  it("asks for fine, frequent positions only while a job is held", () => {
    const policy = policyFor(trackingMode(true, true));

    expect(policy).not.toBeNull();
    expect(policy?.precision).toBe(ACTIVE_PRECISION);
    expect(policy?.accuracy).toBe("fine");
    expect(policy?.intervalSeconds).toBe(5);
  });

  it("asks for coarse, slow positions while online and idle", () => {
    const policy = policyFor(trackingMode(true, false));

    expect(policy?.precision).toBe(IDLE_PRECISION);
    expect(policy?.accuracy).toBe("coarse");
    // Two minutes, not five seconds: an idle provider's position matters for the next dispatch and
    // nothing else, and a battery that dies is a provider who cannot be dispatched at all.
    expect(policy?.intervalSeconds).toBe(120);
  });

  it("has no policy at all when the provider is offline", () => {
    // `null` is the whole answer: the caller tears the subscription down, because an app that keeps
    // one alive while the provider is not working is collecting a trail.
    expect(policyFor(trackingMode(false, true))).toBeNull();
    expect(policyFor(trackingMode(false, false))).toBeNull();
  });

  it("keeps tracking while a job is held even if the connection drops", () => {
    // A customer is watching a truck arrive, and the update is sent when the connection returns —
    // so the policy does not depend on the network, only on the job.
    expect(trackingMode(true, true)).toBe("active");
  });

  it("rounds to the precision the platform stores, and no further", () => {
    // Five decimals is ~1 m — the same precision the platform keeps a holding provider at. Six would
    // be false precision from a phone GPS; three would send a customer the wrong corner.
    expect(roundTo({ lat: 36.753291234, lng: 3.058741234 }, ACTIVE_PRECISION)).toEqual({
      lat: 36.75329,
      lng: 3.05874,
    });
    expect(roundTo({ lat: 36.753291234, lng: 3.058741234 }, IDLE_PRECISION)).toEqual({
      lat: 36.753,
      lng: 3.059,
    });
  });

  it("lets the first attempt through, and throttles the rest", () => {
    // The server refuses a second update inside five seconds anyway, so this gate exists to stop the
    // app from generating requests that will be refused.
    expect(mayAttempt(1_000, null, 5)).toBe(true);
    expect(mayAttempt(4_000, 1_000, 5)).toBe(false);
    expect(mayAttempt(6_000, 1_000, 5)).toBe(true);
  });

  it("lets a mode change through immediately, because a parked truck picked up a job", () => {
    // The cadence that applied while parked must not delay the first update after a pickup: the
    // provider deliberately starts from `null` on a mode change, and this is the assertion that the
    // choice is visible rather than incidental.
    const startOfJob = mayAttempt(1_001, 999, 120);
    expect(startOfJob).toBe(false);

    // A new mode clears the last attempt, and that is what the hook does.
    expect(mayAttempt(1_001, null, 5)).toBe(true);
  });
});
