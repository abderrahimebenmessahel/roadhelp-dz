import { describe, expect, it } from "vitest";
import {
  bestProposalWithinBudget,
  distanceBand,
  hasWholeDinarProposal,
  orderProposalsForDisplay,
  pricingServiceFor,
  proposalBounds,
  proposalPriceMinor,
  publishableMarket,
  type OrderableProposal,
} from "./proposals.js";

const proposal = (overrides: Partial<OrderableProposal> = {}): OrderableProposal => ({
  proposalId: "p1",
  priceMinor: 50_000,
  etaSeconds: 300,
  createdAt: "2026-12-14T10:00:00.000Z",
  ...overrides,
});

describe("proposalBounds", () => {
  it("applies the configured band to the reference", () => {
    const bounds = proposalBounds(50_000, 8000, 15000, 10_000, 200_000);
    expect(bounds.minMinor).toBe(40_000);
    expect(bounds.maxMinor).toBe(75_000);
    expect(bounds.minDzd).toBe(400);
    expect(bounds.maxDzd).toBe(750);
  });

  it("never goes below the minimum fare or above the hard cap", () => {
    const floor = proposalBounds(10_000, 8000, 15000, 12_000, 80_000);
    expect(floor.minMinor).toBe(12_000);
    const cap = proposalBounds(70_000, 8000, 15000, 10_000, 80_000);
    expect(cap.maxMinor).toBe(80_000);
  });

  it("collapses onto the cap when the reference is already capped", () => {
    const bounds = proposalBounds(80_000, 8000, 15000, 10_000, 80_000);
    expect(bounds.minMinor).toBe(64_000);
    expect(bounds.maxMinor).toBe(80_000);
    expect(bounds.maxDzd).toBe(800);
  });

  it("does not overflow int4 for a capped reference", () => {
    const bounds = proposalBounds(800_000, 15000, 15000, 10_000, 800_000);
    expect(bounds.maxMinor).toBe(800_000);
  });

  it("rounds a fractional dinar to whole-dinar limits", () => {
    const bounds = proposalBounds(12_345, 8000, 15000, 1_000, 100_000);
    expect(bounds.minDzd).toBe(Math.ceil(9_876 / 100));
    expect(bounds.maxDzd).toBe(Math.floor(18_517 / 100));
  });
});

describe("proposalPriceMinor", () => {
  const bounds = proposalBounds(50_000, 8000, 15000, 10_000, 200_000);

  it("accepts a whole-dinar price inside the range", () => {
    expect(proposalPriceMinor(500, bounds)).toBe(50_000);
  });

  it("accepts both ends of the range", () => {
    expect(proposalPriceMinor(400, bounds)).toBe(40_000);
    expect(proposalPriceMinor(750, bounds)).toBe(75_000);
  });

  it("refuses a price below, above, or between dinars", () => {
    expect(() => proposalPriceMinor(399, bounds)).toThrow(/between 400 and 750/);
    expect(() => proposalPriceMinor(751, bounds)).toThrow(/between 400 and 750/);
    expect(() => proposalPriceMinor(450.5, bounds)).toThrow(/whole number/);
  });

  it("reports the band when no whole dinar fits", () => {
    // 120..151 minor is inside one dinar's worth: the floor rounds up to 2 DZD, the ceiling down to 1.
    const tiny = proposalBounds(101, 12000, 15000, 100, 160);
    expect(hasWholeDinarProposal(tiny)).toBe(false);
    expect(tiny.maxDzd).toBeLessThan(tiny.minDzd);
    expect(() => proposalPriceMinor(1, tiny)).toThrow(/between/);
  });

  it("refuses a non-positive reference", () => {
    expect(() => proposalBounds(0, 8000, 15000, 0, 100)).toThrow(/referenceMinor/);
    expect(() => proposalBounds(1.5, 8000, 15000, 0, 100)).toThrow(/referenceMinor/);
  });

  it("refuses an inverted or non-integer band", () => {
    expect(() => proposalBounds(100, 15000, 8000, 0, 100)).toThrow(/proposal band/);
    expect(() => proposalBounds(100, 80.5, 15000, 0, 100)).toThrow(/proposal band/);
    expect(() => proposalBounds(100, 0, 15000, 0, 100)).toThrow(/proposal band/);
    expect(() => proposalBounds(100, 8000, 15000.5, 0, 100)).toThrow(/proposal band/);
  });

  it("refuses a non-integer tariff floor or cap", () => {
    expect(() => proposalBounds(100, 8000, 15000, 0.5, 100)).toThrow(/integer minor/);
    expect(() => proposalBounds(100, 8000, 15000, 0, 100.5)).toThrow(/integer minor/);
  });
});

describe("distanceBand", () => {
  it("uses the published bands", () => {
    expect(distanceBand(0)).toBe("0-5");
    expect(distanceBand(4_999)).toBe("0-5");
    expect(distanceBand(5_000)).toBe("5-10");
    expect(distanceBand(9_999)).toBe("5-10");
    expect(distanceBand(10_000)).toBe("10-20");
    expect(distanceBand(19_999)).toBe("10-20");
    expect(distanceBand(20_000)).toBe("20-40");
    expect(distanceBand(39_999)).toBe("20-40");
    expect(distanceBand(40_000)).toBe("40+");
  });

  it("refuses a negative or non-finite distance", () => {
    expect(() => distanceBand(-1)).toThrow(/distanceMeters/);
    expect(() => distanceBand(Number.NaN)).toThrow(/distanceMeters/);
  });
});

describe("pricingServiceFor", () => {
  it("maps each problem to its customer-facing service", () => {
    expect(pricingServiceFor("FLAT_TYRE")).toBe("TYRE_CHANGE");
    expect(pricingServiceFor("BATTERY_DEAD")).toBe("JUMP_START");
    expect(pricingServiceFor("OUT_OF_FUEL")).toBe("FUEL_DELIVERY");
    expect(pricingServiceFor("ACCIDENT")).toBe("TOW_TO_DESTINATION");
    expect(pricingServiceFor("ENGINE")).toBe("MOBILE_MECHANIC_ON_SITE");
  });

  it("fails loudly when a problem has no service mapping", () => {
    expect(() => pricingServiceFor("" as never)).toThrow(/no pricing service/);
  });
});

describe("orderProposalsForDisplay", () => {
  it("orders by price, then ETA, then creation, then id", () => {
    const ordered = orderProposalsForDisplay([
      proposal({ proposalId: "d", priceMinor: 200 }),
      proposal({ proposalId: "c", priceMinor: 100, etaSeconds: 500 }),
      proposal({ proposalId: "b", priceMinor: 100, etaSeconds: 400 }),
      proposal({
        proposalId: "a",
        priceMinor: 100,
        etaSeconds: 400,
        createdAt: "2026-12-14T09:00:00.000Z",
      }),
    ]);
    expect(ordered.map((p) => p.proposalId)).toEqual(["a", "b", "c", "d"]);
  });

  it("falls back to the proposal id when every other field ties", () => {
    const ordered = orderProposalsForDisplay([
      proposal({ proposalId: "b" }),
      proposal({ proposalId: "a" }),
    ]);
    expect(ordered.map((p) => p.proposalId)).toEqual(["a", "b"]);
  });

  it("keeps identical proposals in a stable order (equality branch)", () => {
    const ordered = orderProposalsForDisplay([proposal(), proposal()]);
    expect(ordered).toHaveLength(2);
  });
});

describe("bestProposalWithinBudget", () => {
  it("picks the soonest arrival at or below the budget", () => {
    const chosen = bestProposalWithinBudget(
      [
        proposal({ proposalId: "cheap-slow", priceMinor: 10_000, etaSeconds: 900 }),
        proposal({ proposalId: "fast", priceMinor: 20_000, etaSeconds: 300 }),
        proposal({ proposalId: "too-dear", priceMinor: 30_000, etaSeconds: 100 }),
      ],
      20_000,
    );
    expect(chosen?.proposalId).toBe("fast");
  });

  it("breaks an ETA tie by price, then creation, then id", () => {
    const chosen = bestProposalWithinBudget(
      [
        proposal({ proposalId: "b", priceMinor: 20_000, etaSeconds: 300 }),
        proposal({ proposalId: "a", priceMinor: 10_000, etaSeconds: 300 }),
      ],
      20_000,
    );
    expect(chosen?.proposalId).toBe("a");
  });

  it("returns null when every proposal is above the budget", () => {
    expect(bestProposalWithinBudget([proposal({ priceMinor: 60_000 })], 50_000)).toBeNull();
  });

  it("falls back to creation time and then id on a full tie", () => {
    const older = bestProposalWithinBudget(
      [
        proposal({ proposalId: "b", createdAt: "2026-12-14T11:00:00.000Z" }),
        proposal({ proposalId: "a", createdAt: "2026-12-14T10:00:00.000Z" }),
      ],
      50_000,
    );
    expect(older?.proposalId).toBe("a");

    const byId = bestProposalWithinBudget(
      [proposal({ proposalId: "b" }), proposal({ proposalId: "a" })],
      50_000,
    );
    expect(byId?.proposalId).toBe("a");
  });

  it("refuses a non-positive or fractional budget", () => {
    expect(() => bestProposalWithinBudget([proposal()], 0)).toThrow(/maxBudgetMinor/);
    expect(() => bestProposalWithinBudget([proposal()], 10.5)).toThrow(/maxBudgetMinor/);
  });
});

describe("publishableMarket", () => {
  it("needs five proposals from three providers", () => {
    expect(publishableMarket(4, 3)).toBe(false);
    expect(publishableMarket(5, 2)).toBe(false);
    expect(publishableMarket(5, 3)).toBe(true);
  });
});
