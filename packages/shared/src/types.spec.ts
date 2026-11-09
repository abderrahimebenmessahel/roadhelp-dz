import { describe, expect, it } from "vitest";
import {
  applyBasisPoints,
  addMoney,
  assertSameCurrency,
  isRtl,
  money,
  LOCALES,
  PROBLEM_TO_SERVICE,
  VEHICLE_CLASSES,
  type Money,
} from "./types.js";
import { OutOfRangeError } from "./errors.js";

describe("money", () => {
  it("builds a valid amount", () => {
    expect(money(120000, "DZD")).toEqual({ amountMinor: 120000, currency: "DZD" });
    expect(money(0, "DZD")).toEqual({ amountMinor: 0, currency: "DZD" });
  });

  it("rejects a fractional or unsafe amount rather than rounding it", () => {
    expect(() => money(10.5, "DZD")).toThrow(OutOfRangeError);
    expect(() => money(Number.MAX_SAFE_INTEGER + 10, "DZD")).toThrow(OutOfRangeError);
  });

  it("rejects a negative amount", () => {
    expect(() => money(-1, "DZD")).toThrow(/must not be negative/);
  });
});

describe("addMoney", () => {
  it("adds amounts of the same currency", () => {
    expect(addMoney(money(100, "DZD"), money(250, "DZD"))).toEqual(money(350, "DZD"));
  });

  it("refuses to add different currencies", () => {
    expect(() => addMoney(money(100, "DZD"), { amountMinor: 100, currency: "EUR" })).toThrow(
      /Currency mismatch/,
    );
  });
});

describe("assertSameCurrency", () => {
  it("passes silently for matching currencies", () => {
    expect(() => assertSameCurrency(money(0, "DZD"), money(1, "DZD"))).not.toThrow();
  });

  it("throws for a mismatch", () => {
    expect(() =>
      assertSameCurrency(money(0, "DZD"), { amountMinor: 0, currency: "USD" }),
    ).toThrow();
  });
});

describe("applyBasisPoints", () => {
  it("is a no-op at 10000", () => {
    expect(applyBasisPoints(123456, 10000)).toBe(123456);
  });

  it("computes a percentage surcharge with half-up rounding", () => {
    expect(applyBasisPoints(1000, 2000)).toBe(200);
    expect(applyBasisPoints(100, 1500)).toBe(15);
    // 2.5 rounds up, never down
    expect(applyBasisPoints(25, 1000)).toBe(3);
    expect(applyBasisPoints(15, 500)).toBe(1);
  });

  it("rejects a negative or non-integer rate", () => {
    expect(() => applyBasisPoints(100, -1)).toThrow(OutOfRangeError);
    expect(() => applyBasisPoints(100, 12.5)).toThrow(OutOfRangeError);
  });
});

describe("locales", () => {
  it("has Arabic first, because Arabic is the primary language", () => {
    expect(LOCALES[0]).toBe("ar");
    expect(LOCALES).toContain("fr");
  });

  it("marks only Arabic as right-to-left", () => {
    expect(isRtl("ar")).toBe(true);
    expect(isRtl("fr")).toBe(false);
  });
});

describe("problem-to-service mapping", () => {
  it("never leaves a problem without a service", () => {
    for (const [problem, services] of Object.entries(PROBLEM_TO_SERVICE)) {
      expect(services.length, problem).toBeGreaterThan(0);
    }
  });

  it("routes a flat tyre to a tyre change first, not a tow truck", () => {
    expect(PROBLEM_TO_SERVICE.FLAT_TYRE[0]).toBe("TYRE_CHANGE");
  });

  it("routes an out-of-fuel situation to fuel delivery", () => {
    expect(PROBLEM_TO_SERVICE.OUT_OF_FUEL[0]).toBe("FUEL_DELIVERY");
  });

  it("routes an accident to towing only", () => {
    expect(PROBLEM_TO_SERVICE.ACCIDENT).toEqual(["TOW_TO_DESTINATION"]);
  });

  it("keeps every vehicle class in the tariff multiplier domain", () => {
    expect(VEHICLE_CLASSES).toContain("MOTORBIKE");
    expect(VEHICLE_CLASSES.length).toBeGreaterThan(0);
  });

  it("rejects an amount that is not money", () => {
    const bad: Money = { amountMinor: Number.NaN, currency: "DZD" };
    expect(() => addMoney(bad, money(0, "DZD"))).toThrow(OutOfRangeError);
  });
});
