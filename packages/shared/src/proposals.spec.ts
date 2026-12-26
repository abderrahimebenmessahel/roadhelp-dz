import { describe, expect, it } from "vitest";
import {
  bestProposalWithinBudget,
  DEFAULT_PROPOSAL_MAX_DZD,
  DEFAULT_HIGH_PRICE_WARNING_MULTIPLE,
  DEFAULT_PROPOSAL_MIN_BP,
  DEFAULT_PROPOSAL_MAX_BP,
  DEFAULT_PROPOSAL_RANGE_ENABLED,
  DEFAULT_UNUSUAL_PRICE_MULTIPLE,
  MAX_PROPOSAL_MAX_DZD,
  distanceBand,
  hasWholeDinarProposal,
  highPriceThresholdMinor,
  isHighPriceProposal,
  orderProposalsForDisplay,
  pricingServiceFor,
  proposalBounds,
  proposalPriceMinor,
  publishableMarket,
  unusualPriceThresholdMinor,
  type OrderableProposal,
} from "./proposals.js";

const proposal = (overrides: Partial<OrderableProposal> = {}): OrderableProposal => ({
  proposalId: "p1",
  priceMinor: 50_000,
  etaSeconds: 300,
  createdAt: "2026-12-14T10:00:00.000Z",
  ...overrides,
});

describe("proposal defaults and bounds", () => {
  const open = { enabled: false, minBp: DEFAULT_PROPOSAL_MIN_BP, maxBp: DEFAULT_PROPOSAL_MAX_BP };
  const band = { enabled: true, minBp: DEFAULT_PROPOSAL_MIN_BP, maxBp: DEFAULT_PROPOSAL_MAX_BP };

  it("ships with the range off and a very high technical ceiling", () => {
    expect(DEFAULT_PROPOSAL_RANGE_ENABLED).toBe(false);
    expect(DEFAULT_PROPOSAL_MAX_DZD).toBe(10_000_000);
    expect(MAX_PROPOSAL_MAX_DZD).toBe(21_474_836);

    const bounds = proposalBounds(50_000, open);
    expect(bounds.rangeEnforced).toBe(false);
    expect(bounds.minMinor).toBe(100);
    expect(bounds.minDzd).toBe(1);
    expect(bounds.maxMinor).toBe(DEFAULT_PROPOSAL_MAX_DZD * 100);
    expect(bounds.maxDzd).toBe(DEFAULT_PROPOSAL_MAX_DZD);
  });

  it("honours a configured technical ceiling when the range is off", () => {
    const bounds = proposalBounds(50_000, open, 500);
    expect(bounds.maxDzd).toBe(500);
    expect(bounds.maxMinor).toBe(50_000);
    expect(bounds.rangeEnforced).toBe(false);
  });

  it("applies an explicitly enabled configured band to the reference", () => {
    const bounds = proposalBounds(50_000, band);
    expect(bounds.rangeEnforced).toBe(true);
    expect(bounds.minMinor).toBe(40_000);
    expect(bounds.maxMinor).toBe(75_000);
    expect(bounds.minDzd).toBe(400);
    expect(bounds.maxDzd).toBe(750);
  });

  it("clamps an enabled band to the technical ceiling without applying the tariff cap", () => {
    const bounds = proposalBounds(800_000, { enabled: true, minBp: 15000, maxBp: 20000 }, 14_000);
    expect(bounds.maxDzd).toBe(14_000);
    expect(bounds.maxMinor).toBe(1_400_000);
    expect(bounds.minDzd).toBe(12_000);

    const collapsed = proposalBounds(800_000, { enabled: true, minBp: 20000, maxBp: 20000 }, 1000);
    expect(collapsed.minDzd).toBe(1000);
    expect(collapsed.maxDzd).toBe(1000);
  });

  it("rounds a fractional dinar to whole-dinar limits", () => {
    const bounds = proposalBounds(12_345, band);
    expect(bounds.minDzd).toBe(Math.ceil(9_876 / 100));
    expect(bounds.maxDzd).toBe(Math.floor(18_517 / 100));
  });

  it("reports an enabled band with no whole dinar as empty, never as a range", () => {
    const tiny = proposalBounds(101, { enabled: true, minBp: 12000, maxBp: 15000 });
    expect(hasWholeDinarProposal(tiny)).toBe(false);
    expect(tiny.maxDzd).toBeLessThan(tiny.minDzd);
  });

  it("treats an open range as always able to take a whole-dinar proposal", () => {
    expect(hasWholeDinarProposal(proposalBounds(101, open))).toBe(true);
    expect(
      hasWholeDinarProposal({
        referenceMinor: 101,
        minMinor: 200,
        maxMinor: 100,
        minDzd: 2,
        maxDzd: 1,
        rangeEnforced: false,
      }),
    ).toBe(true);
  });

  it("refuses a non-positive reference or an invalid technical ceiling", () => {
    expect(() => proposalBounds(0, open)).toThrow(/referenceMinor/);
    expect(() => proposalBounds(1.5, open)).toThrow(/referenceMinor/);
    expect(() => proposalBounds(100, open, 0)).toThrow(/technical ceiling/);
    expect(() => proposalBounds(100, open, 1.5)).toThrow(/technical ceiling/);
    expect(() => proposalBounds(100, open, MAX_PROPOSAL_MAX_DZD + 1)).toThrow(/technical ceiling/);
  });

  it("refuses an inverted or non-integer band even while the range is off", () => {
    expect(() => proposalBounds(100, { ...open, minBp: 15000, maxBp: 8000 })).toThrow(
      /proposal band/,
    );
    expect(() => proposalBounds(100, { ...open, minBp: 80.5, maxBp: 15000 })).toThrow(
      /proposal band/,
    );
    expect(() => proposalBounds(100, { ...open, minBp: 0, maxBp: 15000 })).toThrow(/proposal band/);
    expect(() => proposalBounds(100, { ...open, minBp: 8000, maxBp: 15000.5 })).toThrow(
      /proposal band/,
    );
  });
});

describe("proposalPriceMinor", () => {
  const openBounds = proposalBounds(50_000, {
    enabled: false,
    minBp: DEFAULT_PROPOSAL_MIN_BP,
    maxBp: DEFAULT_PROPOSAL_MAX_BP,
  });
  const bounds = proposalBounds(50_000, {
    enabled: true,
    minBp: DEFAULT_PROPOSAL_MIN_BP,
    maxBp: DEFAULT_PROPOSAL_MAX_BP,
  });

  it("accepts any positive whole-dinar price up to the ceiling when the range is off", () => {
    expect(proposalPriceMinor(1, openBounds)).toBe(100);
    expect(proposalPriceMinor(50_000, openBounds)).toBe(5_000_000);
    expect(proposalPriceMinor(DEFAULT_PROPOSAL_MAX_DZD, openBounds)).toBe(1_000_000_000);
  });

  it("refuses zero, fractions, and anything above the technical ceiling", () => {
    expect(() => proposalPriceMinor(0, openBounds)).toThrow(/positive whole number/);
    expect(() => proposalPriceMinor(-1, openBounds)).toThrow(/positive whole number/);
    expect(() => proposalPriceMinor(450.5, openBounds)).toThrow(/positive whole number/);
    expect(() => proposalPriceMinor(DEFAULT_PROPOSAL_MAX_DZD + 1, openBounds)).toThrow(
      /at most 10000000 DZD/,
    );
  });

  it("enforces an explicitly enabled band, keeping the old boundary semantics", () => {
    expect(proposalPriceMinor(500, bounds)).toBe(50_000);
    expect(proposalPriceMinor(400, bounds)).toBe(40_000);
    expect(proposalPriceMinor(750, bounds)).toBe(75_000);
    expect(() => proposalPriceMinor(399, bounds)).toThrow(/between 400 and 750/);
    expect(() => proposalPriceMinor(751, bounds)).toThrow(/between 400 and 750/);
  });

  it("reports an enabled band with no whole dinar as unavailable", () => {
    const tiny = proposalBounds(101, { enabled: true, minBp: 12000, maxBp: 15000 });
    expect(() => proposalPriceMinor(1, tiny)).toThrow(/between/);
  });
});

describe("price protections that do not limit the driver", () => {
  it("warns above the configured multiple of the reference when no average exists", () => {
    expect(DEFAULT_HIGH_PRICE_WARNING_MULTIPLE).toBe(2);
    expect(highPriceThresholdMinor(50_000, null)).toBe(100_000);
    expect(isHighPriceProposal(100_000, 50_000, null)).toBe(false);
    expect(isHighPriceProposal(100_001, 50_000, null)).toBe(true);
  });

  it("uses the lower of the reference and published-average thresholds", () => {
    expect(highPriceThresholdMinor(50_000, 70_000)).toBe(100_000);
    expect(highPriceThresholdMinor(50_000, 30_000)).toBe(60_000);
    expect(highPriceThresholdMinor(50_000, 30_000, 2.5)).toBe(75_000);
    expect(isHighPriceProposal(60_001, 50_000, 30_000)).toBe(true);
  });

  it("validates every threshold input and accepts a custom multiple", () => {
    expect(highPriceThresholdMinor(50_000, null, 3)).toBe(150_000);
    expect(() => highPriceThresholdMinor(0, null)).toThrow(/referenceMinor/);
    expect(() => highPriceThresholdMinor(1.5, null)).toThrow(/referenceMinor/);
    expect(() => highPriceThresholdMinor(100, null, 0)).toThrow(/high-price multiple/);
    expect(() => highPriceThresholdMinor(100, null, Number.NaN)).toThrow(/high-price multiple/);
    expect(() => highPriceThresholdMinor(100, 0)).toThrow(/averageMeanMinor/);
    expect(() => highPriceThresholdMinor(100, Number.NaN)).toThrow(/averageMeanMinor/);
    expect(() => isHighPriceProposal(0, 100, null)).toThrow(/priceMinor/);
    expect(() => isHighPriceProposal(1.5, 100, null)).toThrow(/priceMinor/);
  });

  it("computes the provider-side unusual-price threshold", () => {
    expect(DEFAULT_UNUSUAL_PRICE_MULTIPLE).toBe(3);
    expect(unusualPriceThresholdMinor(50_000)).toBe(150_000);
    expect(unusualPriceThresholdMinor(50_000, 2.5)).toBe(125_000);
    expect(() => unusualPriceThresholdMinor(0)).toThrow(/referenceMinor/);
    expect(() => unusualPriceThresholdMinor(1.5)).toThrow(/referenceMinor/);
    expect(() => unusualPriceThresholdMinor(100, 0)).toThrow(/unusual-price multiple/);
    expect(() => unusualPriceThresholdMinor(100, Number.NaN)).toThrow(/unusual-price multiple/);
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
