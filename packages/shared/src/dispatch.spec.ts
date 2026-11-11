import { describe, expect, it } from "vitest";
import {
  DEFAULT_DISPATCH_POLICY,
  eligibleCandidates,
  fairnessForLoad,
  offerTimeouts,
  rankCandidates,
  shouldEscalate,
  type DispatchCandidate,
} from "./dispatch.js";
import { OutOfRangeError } from "./errors.js";

const candidate = (overrides: Partial<DispatchCandidate> = {}): DispatchCandidate => ({
  providerId: "p1",
  distanceMeters: 1000,
  etaSeconds: 300,
  services: ["TYRE_CHANGE", "TOW_TO_DESTINATION"],
  fairnessScore: 0.5,
  online: true,
  ...overrides,
});

describe("fairnessForLoad", () => {
  it("scores an idle provider highest", () => {
    expect(fairnessForLoad(0)).toBe(1);
  });

  it("halves the score after one recent job, so a busy provider is not offered everything", () => {
    expect(fairnessForLoad(1)).toBeCloseTo(0.5, 10);
    expect(fairnessForLoad(2)).toBeCloseTo(1 / 3, 10);
    expect(fairnessForLoad(3)).toBeCloseTo(0.25, 10);
  });

  it("is monotone: more recent work never increases the score", () => {
    const scores = [0, 1, 2, 5, 10].map(fairnessForLoad);
    for (const [index, score] of scores.entries()) {
      const next = scores[index + 1];
      if (next !== undefined) expect(next).toBeLessThan(score);
    }
  });

  it("never leaves 0..1, however much work there has been", () => {
    expect(fairnessForLoad(10_000)).toBeGreaterThan(0);
    expect(fairnessForLoad(10_000)).toBeLessThanOrEqual(1);
  });

  it("refuses a negative or fractional job count rather than guessing", () => {
    expect(() => fairnessForLoad(-1)).toThrow(OutOfRangeError);
    expect(() => fairnessForLoad(1.5)).toThrow(OutOfRangeError);
  });
});

describe("eligibleCandidates", () => {
  it("keeps only online providers that offer every required service", () => {
    const candidates = [
      candidate({ providerId: "ok" }),
      candidate({ providerId: "offline", online: false }),
      candidate({ providerId: "wrong-service", services: ["JUMP_START"] }),
    ];
    const eligible = eligibleCandidates(candidates, ["TYRE_CHANGE"]);
    expect(eligible.map((c) => c.providerId)).toEqual(["ok"]);
  });

  it("requires all services when several are required", () => {
    const candidates = [
      candidate({ providerId: "both", services: ["TYRE_CHANGE", "JUMP_START"] }),
      candidate({ providerId: "one", services: ["TYRE_CHANGE"] }),
    ];
    expect(
      eligibleCandidates(candidates, ["TYRE_CHANGE", "JUMP_START"]).map((c) => c.providerId),
    ).toEqual(["both"]);
  });

  it("excludes every candidate when nothing can serve the request", () => {
    expect(eligibleCandidates([candidate()], ["FUEL_DELIVERY"])).toEqual([]);
  });

  it("returns an empty list for an empty candidate list", () => {
    expect(eligibleCandidates([], ["TYRE_CHANGE"])).toEqual([]);
  });
});

describe("rankCandidates", () => {
  it("puts the closest provider first", () => {
    const ranked = rankCandidates([
      candidate({ providerId: "far", distanceMeters: 9000 }),
      candidate({ providerId: "near", distanceMeters: 500 }),
    ]);
    expect(ranked.map((c) => c.providerId)).toEqual(["near", "far"]);
  });

  it("lets a high fairness score overtake a mid-distance competitor", () => {
    const ranked = rankCandidates([
      candidate({ providerId: "closer-but-unfair", distanceMeters: 2000, fairnessScore: 0 }),
      candidate({ providerId: "further-but-fair", distanceMeters: 3000, fairnessScore: 1 }),
    ]);
    expect(ranked.map((c) => c.providerId)).toEqual(["further-but-fair", "closer-but-unfair"]);
  });

  it("is deterministic and stable for equal scores", () => {
    const candidates = [
      candidate({ providerId: "a", distanceMeters: 1000 }),
      candidate({ providerId: "b", distanceMeters: 1000 }),
      candidate({ providerId: "c", distanceMeters: 1000 }),
    ];
    const first = rankCandidates(candidates).map((c) => c.providerId);
    const second = rankCandidates([...candidates].reverse()).map((c) => c.providerId);
    // Equal distance and fairness, so the input order decides; that decision is stable.
    expect(first).toEqual(["a", "b", "c"]);
    expect(second).toEqual(["c", "b", "a"]);
  });

  it("returns an empty list for no candidates", () => {
    expect(rankCandidates([])).toEqual([]);
  });

  it("rejects weights that do not sum to 100%", () => {
    expect(() => rankCandidates([candidate()], 6000, 3000)).toThrow(OutOfRangeError);
    expect(() => rankCandidates([candidate()], 10_000, 0)).not.toThrow();
  });
});

describe("offerTimeouts", () => {
  it("never sends more offers than the batch size", () => {
    const timeouts = offerTimeouts(10, DEFAULT_DISPATCH_POLICY);
    expect(timeouts).toHaveLength(DEFAULT_DISPATCH_POLICY.batchSize);
    expect(timeouts.every((t) => t === DEFAULT_DISPATCH_POLICY.offerTimeoutSeconds)).toBe(true);
  });

  it("returns an empty list for an empty batch", () => {
    expect(offerTimeouts(0, DEFAULT_DISPATCH_POLICY)).toEqual([]);
  });

  it("rejects a negative batch", () => {
    expect(() => offerTimeouts(-1, DEFAULT_DISPATCH_POLICY)).toThrow(OutOfRangeError);
  });
});

describe("shouldEscalate", () => {
  it("escalates once the rounds are exhausted", () => {
    expect(shouldEscalate(4, DEFAULT_DISPATCH_POLICY)).toBe(false);
    expect(shouldEscalate(5, DEFAULT_DISPATCH_POLICY)).toBe(true);
    expect(shouldEscalate(6, DEFAULT_DISPATCH_POLICY)).toBe(true);
  });

  it("rejects a nonsense round number", () => {
    expect(() => shouldEscalate(-1, DEFAULT_DISPATCH_POLICY)).toThrow(OutOfRangeError);
    expect(() => shouldEscalate(1.5, DEFAULT_DISPATCH_POLICY)).toThrow(OutOfRangeError);
  });
});
