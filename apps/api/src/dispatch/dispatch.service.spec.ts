import { describe, expect, it } from "vitest";
import {
  DEFAULT_DISPATCH_POLICY,
  rankForOffer,
  shouldEscalate,
  type DispatchCandidate,
} from "./dispatch.service.js";

const candidate = (
  providerId: string,
  roadMeters: number,
  fairnessScore = 0.5,
): DispatchCandidate => ({
  providerId,
  providerClass: "VULCANISATEUR",
  legalName: providerId,
  crowFliesMeters: roadMeters * 0.8,
  roadMeters,
  etaSeconds: roadMeters / 10,
  fairnessScore,
});

describe("rankForOffer", () => {
  it("puts the closest provider first when fairness is equal", () => {
    const ranked = rankForOffer([
      candidate("far", 9000),
      candidate("near", 500),
      candidate("mid", 4000),
    ]);
    expect(ranked.map((c) => c.providerId)).toEqual(["near", "mid", "far"]);
  });

  it("lets a high fairness score overtake a slightly closer competitor", () => {
    const ranked = rankForOffer([
      candidate("closer-unfair", 2000, 0),
      candidate("further-fair", 3000, 1),
    ]);
    // 5000 max; closer scores (1 - 0.4)*0.7 = 0.42, further scores (1 - 0.6)*0.7 + 0.3 = 0.58
    expect(ranked.map((c) => c.providerId)).toEqual(["further-fair", "closer-unfair"]);
  });

  it("never lets fairness alone produce an ordering that ignores distance entirely", () => {
    const ranked = rankForOffer([
      candidate("very-far-and-fair", 100_000, 1),
      candidate("near-and-unfair", 100, 0),
    ]);
    expect(ranked[0]?.providerId).toBe("near-and-unfair");
  });

  it("is deterministic and stable for equal scores", () => {
    const list = [candidate("a", 1000), candidate("b", 1000), candidate("c", 1000)];
    expect(rankForOffer(list).map((c) => c.providerId)).toEqual(["a", "b", "c"]);
    expect(rankForOffer([...list].reverse()).map((c) => c.providerId)).toEqual(["c", "b", "a"]);
  });

  it("returns an empty list for no candidates", () => {
    expect(rankForOffer([])).toEqual([]);
  });

  it("handles a single candidate", () => {
    expect(rankForOffer([candidate("only", 1)])).toHaveLength(1);
  });

  it("handles a provider at zero distance", () => {
    const ranked = rankForOffer([candidate("same-place", 0), candidate("far", 1000)]);
    expect(ranked[0]?.providerId).toBe("same-place");
  });

  it("clamps a fairness score outside 0..1 instead of trusting it", () => {
    const ranked = rankForOffer([candidate("over", 1000, 5), candidate("under", 1000, -5)]);
    expect(ranked).toHaveLength(2);
  });
});

describe("shouldEscalate", () => {
  it("escalates exactly when the rounds are exhausted", () => {
    expect(shouldEscalate(4, DEFAULT_DISPATCH_POLICY)).toBe(false);
    expect(shouldEscalate(5, DEFAULT_DISPATCH_POLICY)).toBe(true);
    expect(shouldEscalate(9, DEFAULT_DISPATCH_POLICY)).toBe(true);
  });

  it("never escalates on round zero", () => {
    expect(shouldEscalate(0, DEFAULT_DISPATCH_POLICY)).toBe(false);
  });
});
