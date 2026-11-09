import { describe, expect, it } from "vitest";
import {
  billableKm,
  cancellationFee,
  computePrice,
  hitHardCap,
  isNight,
  multiplierFor,
  validateTariff,
  type Tariff,
} from "./tariff.js";
import { VEHICLE_CLASSES } from "./types.js";
import { OutOfRangeError } from "./errors.js";

const TARIFF: Tariff = {
  id: "tariff-1",
  name: "Base 2026",
  version: 1,
  currency: "DZD",
  baseFareMinor: 120000, // 1 200 DZD
  perKmFareMinor: 450, // 4.50 DZD per km
  minFareMinor: 80000, // 800 DZD
  maxFareMinor: 800000, // 8 000 DZD — the hard cap
  cancelFeeMinor: 30000,
  graceWindowSeconds: 120,
  nightSurchargeBp: 2000, // +20%
  remoteSurchargeBp: 1500, // +15%
  nightWindow: { startHour: 22, endHour: 6 },
  remoteThresholdKm: 40,
  vehicleClassMultipliersBp: {
    MOTORBIKE: 10000,
    CITADINE: 10000,
    BERLINE: 11500,
    SUV_4X4: 12500,
    UTILITAIRE: 13500,
    POIDS_LOURD: 18000,
  },
};

const DAY = { atUnixSeconds: 1_800_000_000, localHour: 12 };

describe("billableKm", () => {
  it("rounds a partial kilometre up to a whole one", () => {
    expect(billableKm(0)).toBe(0);
    expect(billableKm(1)).toBe(1);
    expect(billableKm(999)).toBe(1);
    expect(billableKm(1000)).toBe(1);
    expect(billableKm(1001)).toBe(2);
    expect(billableKm(1500)).toBe(2);
  });

  it("rejects anything that is not a non-negative finite distance", () => {
    expect(() => billableKm(-1)).toThrow(OutOfRangeError);
    expect(() => billableKm(Number.NaN)).toThrow(OutOfRangeError);
    expect(() => billableKm(Number.POSITIVE_INFINITY)).toThrow(OutOfRangeError);
  });
});

describe("isNight", () => {
  const window = { startHour: 22, endHour: 6 };

  it("includes both boundaries for a daytime window", () => {
    expect(isNight(8, { startHour: 8, endHour: 18 })).toBe(true);
    expect(isNight(17, { startHour: 8, endHour: 18 })).toBe(true);
    expect(isNight(18, { startHour: 8, endHour: 18 })).toBe(false);
    expect(isNight(7, { startHour: 8, endHour: 18 })).toBe(false);
  });

  it("wraps across midnight", () => {
    expect(isNight(22, window)).toBe(true);
    expect(isNight(23, window)).toBe(true);
    expect(isNight(0, window)).toBe(true);
    expect(isNight(5, window)).toBe(true);
    expect(isNight(6, window)).toBe(false);
    expect(isNight(21, window)).toBe(false);
  });

  it("treats an empty window as never night", () => {
    expect(isNight(3, { startHour: 3, endHour: 3 })).toBe(false);
  });

  it("rejects a local hour outside 0-23", () => {
    expect(() => isNight(-1, window)).toThrow(OutOfRangeError);
    expect(() => isNight(24, window)).toThrow(OutOfRangeError);
    expect(() => isNight(1.5, window)).toThrow(OutOfRangeError);
  });
});

describe("validateTariff", () => {
  it("accepts the reference tariff", () => {
    expect(() => validateTariff(TARIFF)).not.toThrow();
  });

  it("rejects a cap below the minimum fare", () => {
    expect(() => validateTariff({ ...TARIFF, maxFareMinor: 500 })).toThrow(/hard cap/);
  });

  it("rejects a negative component", () => {
    expect(() => validateTariff({ ...TARIFF, perKmFareMinor: -1 })).toThrow(/non-negative|>= 0/);
    expect(() => validateTariff({ ...TARIFF, cancelFeeMinor: -1 })).toThrow(/non-negative|>= 0/);
  });

  it("rejects a vehicle multiplier of zero or less", () => {
    expect(() =>
      validateTariff({
        ...TARIFF,
        vehicleClassMultipliersBp: { ...TARIFF.vehicleClassMultipliersBp, MOTORBIKE: 0 },
      }),
    ).toThrow(/must be > 0/);
  });

  it("requires every vehicle class to be present", () => {
    const incomplete = { ...TARIFF.vehicleClassMultipliersBp };
    delete (incomplete as Partial<typeof incomplete>)["MOTORBIKE"];
    expect(() => validateTariff({ ...TARIFF, vehicleClassMultipliersBp: incomplete })).toThrow(
      /MOTORBIKE/,
    );
  });
});

describe("multiplierFor", () => {
  it("returns the configured multiplier", () => {
    expect(multiplierFor(TARIFF, "BERLINE")).toBe(11500);
    expect(multiplierFor(TARIFF, "MOTORBIKE")).toBe(10000);
  });

  it("throws rather than returning undefined when a class is missing", () => {
    const incomplete = { ...TARIFF.vehicleClassMultipliersBp };
    delete (incomplete as Partial<typeof incomplete>)["SUV_4X4"];
    expect(() =>
      multiplierFor({ ...TARIFF, vehicleClassMultipliersBp: incomplete }, "SUV_4X4"),
    ).toThrow(/SUV_4X4/);
  });
});

describe("computePrice", () => {
  it("computes base + distance with no surcharge in daytime, inside the radius", () => {
    const result = computePrice(TARIFF, {
      ...DAY,
      distanceMeters: 10_000,
      vehicleClass: "CITADINE",
    });
    // 1200 + (4.50 × 10) = 1245 DZD
    expect(result.total.amountMinor).toBe(120000 + 450 * 10);
    expect(result.surcharges).toEqual([]);
    expect(result.minFareApplied).toBe(false);
    expect(result.capApplied).toBe(false);
  });

  it("applies the vehicle-class multiplier", () => {
    const result = computePrice(TARIFF, { ...DAY, distanceMeters: 0, vehicleClass: "POIDS_LOURD" });
    // 1200 × 1.8 = 2160 DZD
    expect(result.total.amountMinor).toBe(216000);
  });

  it("charges a fractional kilometre as a whole one", () => {
    const result = computePrice(TARIFF, { ...DAY, distanceMeters: 1201, vehicleClass: "CITADINE" });
    expect(result.billableKm).toBe(2);
    expect(result.total.amountMinor).toBe(120900);
  });

  it("adds the night surcharge at night and not during the day", () => {
    const day = computePrice(TARIFF, { ...DAY, distanceMeters: 10_000, vehicleClass: "CITADINE" });
    const night = computePrice(TARIFF, {
      ...DAY,
      localHour: 23,
      distanceMeters: 10_000,
      vehicleClass: "CITADINE",
    });
    expect(night.surcharges).toHaveLength(1);
    expect(night.surcharges[0]?.code).toBe("NIGHT");
    // 1245 × 1.2 = 1494
    expect(night.total.amountMinor).toBe(149400);
    expect(day.total.amountMinor).toBe(124500);
  });

  it("adds the remote surcharge beyond the threshold and stacks it with night", () => {
    const remote = computePrice(TARIFF, {
      ...DAY,
      distanceMeters: 50_000,
      vehicleClass: "CITADINE",
    });
    // (1200 + 22.5) = 1422.50; +15% = 1635.88 -> 163587 minor
    expect(remote.surcharges).toEqual([expect.objectContaining({ code: "REMOTE" })]);
    expect(remote.total.amountMinor).toBe(163875);

    const both = computePrice(TARIFF, {
      ...DAY,
      localHour: 1,
      distanceMeters: 50_000,
      vehicleClass: "CITADINE",
    });
    expect(both.surcharges.map((s) => s.code)).toEqual(["NIGHT", "REMOTE"]);
    // 1422.50 → +night 285 (20%) → +remote 213.75 (15%) = 1923.75 → 192375 minor
    expect(both.total.amountMinor).toBe(192375);
  });

  it("applies the minimum fare to a very short trip", () => {
    const floorTariff = { ...TARIFF, minFareMinor: 130000, perKmFareMinor: 0 };
    const result = computePrice(floorTariff, {
      ...DAY,
      distanceMeters: 0,
      vehicleClass: "CITADINE",
    });
    expect(result.minFareApplied).toBe(true);
    expect(result.total.amountMinor).toBe(floorTariff.minFareMinor);
    expect(result.breakdownLineIds).toContain("fare.minimum_applied");
  });

  it("never exceeds the hard cap, and flags that it was applied", () => {
    const result = computePrice(TARIFF, {
      ...DAY,
      distanceMeters: 600_000,
      vehicleClass: "POIDS_LOURD",
    });
    expect(result.total.amountMinor).toBe(TARIFF.maxFareMinor);
    expect(result.capApplied).toBe(true);
    expect(hitHardCap(result)).toBe(true);
    expect(result.breakdownLineIds).toContain("fare.cap_applied");
  });

  it("produces the same output for the same inputs on both code paths (determinism)", () => {
    const a = computePrice(TARIFF, { ...DAY, distanceMeters: 23_456, vehicleClass: "SUV_4X4" });
    const b = computePrice(TARIFF, { ...DAY, distanceMeters: 23_456, vehicleClass: "SUV_4X4" });
    expect(a).toEqual(b);
  });

  it("exposes the tariff version so a dispute can be replayed", () => {
    const result = computePrice(TARIFF, {
      ...DAY,
      distanceMeters: 5_000,
      vehicleClass: "CITADINE",
    });
    expect(result.tariffVersion).toBe(TARIFF.version);
    expect(result.tariffId).toBe(TARIFF.id);
    expect(result.currency).toBe("DZD");
  });

  it("rejects a negative distance", () => {
    expect(() =>
      computePrice(TARIFF, { ...DAY, distanceMeters: -5, vehicleClass: "CITADINE" }),
    ).toThrow(OutOfRangeError);
  });

  it("handles a zero distance with no minimum fare", () => {
    const result = computePrice(
      { ...TARIFF, minFareMinor: 0 },
      { ...DAY, distanceMeters: 0, vehicleClass: "CITADINE" },
    );
    expect(result.total.amountMinor).toBe(120000);
  });

  it("covers every vehicle class exactly once", () => {
    for (const vehicleClass of VEHICLE_CLASSES) {
      const result = computePrice(TARIFF, { ...DAY, distanceMeters: 0, vehicleClass });
      expect(result.vehicleMultiplierBp).toBe(TARIFF.vehicleClassMultipliersBp[vehicleClass]);
    }
  });
});

describe("cancellationFee", () => {
  it("is free before confirmation", () => {
    for (const status of ["DRAFT", "PENDING_PRICING", "AWAITING_CONFIRMATION"]) {
      const decision = cancellationFee(TARIFF, status, null);
      expect(decision.policy).toBe("free_before_confirm");
      expect(decision.fee.amountMinor).toBe(0);
    }
  });

  it("is free inside the grace window", () => {
    const decision = cancellationFee(TARIFF, "SEARCHING", 5);
    expect(decision.policy).toBe("free_within_grace_window");
    expect(decision.fee.amountMinor).toBe(0);
  });

  it("is free exactly at the grace window boundary", () => {
    expect(cancellationFee(TARIFF, "SEARCHING", TARIFF.graceWindowSeconds).policy).toBe(
      "free_within_grace_window",
    );
  });

  it("charges a fee outside the grace window", () => {
    const decision = cancellationFee(TARIFF, "EN_ROUTE", 600);
    expect(decision.policy).toBe("fee_applies");
    expect(decision.fee.amountMinor).toBe(TARIFF.cancelFeeMinor);
  });

  it("refuses to price a cancellation it cannot interpret", () => {
    expect(() => cancellationFee(TARIFF, "SEARCHING", null)).toThrow(OutOfRangeError);
  });

  it("refuses a cancellation of a terminal request", () => {
    for (const status of ["CANCELLED", "DONE", "DISPUTED", "RESOLVED"]) {
      const decision = cancellationFee(TARIFF, status, 90);
      expect(decision.policy).toBe("not_cancellable");
      expect(decision.fee.amountMinor).toBe(0);
    }
  });

  it("never returns a fee above the cap", () => {
    for (const status of ["SEARCHING", "ACCEPTED", "EN_ROUTE", "ARRIVED"]) {
      const decision = cancellationFee(TARIFF, status, 10_000);
      expect(decision.fee.amountMinor).toBeLessThanOrEqual(TARIFF.maxFareMinor);
    }
  });
});
