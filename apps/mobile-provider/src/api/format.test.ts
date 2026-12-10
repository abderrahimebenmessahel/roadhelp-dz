/**
 * The offer card's numbers.
 *
 * THE BUG THESE GUARD: the card printed `Math.round(metres / 100) / 10` with a hard-coded " km", so a
 * pickup 400 m away read "0 km" — a driver deciding whether to accept read the number as "at your
 * feet". Below 1 km the card must speak metres; from 1 km it must speak kilometres with one decimal.
 * The ETA is rounded to whole minutes rather than truncated, because 89 seconds is "1 min" to a person.
 */

import { describe, expect, it } from "vitest";
import { formatDistance, formatEta } from "./format";

describe("formatDistance", () => {
  it("shows metres below one kilometre", () => {
    expect(formatDistance(0, "fr")).toBe("0 m");
    expect(formatDistance(12, "fr")).toBe("12 m");
    expect(formatDistance(450, "fr")).toBe("450 m");
    expect(formatDistance(999, "fr")).toBe("999 m");
  });

  it("shows kilometres with one decimal from one kilometre", () => {
    // Both app languages use the comma as the decimal separator; Intl is the authority, not a string
    // built with a dot.
    expect(formatDistance(1000, "fr")).toBe("1,0 km");
    expect(formatDistance(3040, "fr")).toBe("3,0 km");
    expect(formatDistance(12500, "fr")).toBe("12,5 km");
    expect(formatDistance(1000, "ar")).toBe("1,0 km");
  });

  it("rounds a boundary value up rather than printing 1000 m", () => {
    expect(formatDistance(999.7, "fr")).toBe("1,0 km");
  });

  it("never prints NaN or a negative distance", () => {
    expect(formatDistance(Number.NaN, "fr")).toBe("0 m");
    expect(formatDistance(-20, "fr")).toBe("0 m");
  });
});

describe("formatEta", () => {
  it("rounds to whole minutes", () => {
    expect(formatEta(0, "fr")).toBe("0 min");
    expect(formatEta(29, "fr")).toBe("0 min");
    expect(formatEta(89, "fr")).toBe("1 min");
    expect(formatEta(600, "fr")).toBe("10 min");
  });

  it("never prints NaN", () => {
    expect(formatEta(Number.NaN, "fr")).toBe("0 min");
  });
});
