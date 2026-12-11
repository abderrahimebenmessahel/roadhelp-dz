/**
 * The offer card's numbers.
 *
 * THE BUG THESE GUARD: the card printed `Math.round(metres / 100) / 10` with a hard-coded " km", so a
 * pickup 400 m away read "0 km" — a driver deciding whether to accept read the number as "at your
 * feet". Below 1 km the card must speak metres; from 1 km it must speak kilometres with one decimal.
 * The ETA is rounded to whole minutes rather than truncated, because 89 seconds is "1 min" to a person.
 */

import { describe, expect, it } from "vitest";
import { formatDistance, formatEta, formatMoney, formatPercent } from "./format";

describe("formatDistance", () => {
  it("shows metres below one kilometre", () => {
    expect(formatDistance(0, "fr")).toBe("0 m");
    expect(formatDistance(12, "fr")).toBe("12 m");
    expect(formatDistance(450, "fr")).toBe("450 m");
    expect(formatDistance(999, "fr")).toBe("999 m");
    expect(formatDistance(450, "ar")).toBe("450 م");
  });

  it("shows kilometres with one decimal from one kilometre", () => {
    // Both app languages use the comma as the decimal separator; Intl is the authority, not a string
    // built with a dot.
    expect(formatDistance(1000, "fr")).toBe("1,0 km");
    expect(formatDistance(3040, "fr")).toBe("3,0 km");
    expect(formatDistance(12500, "fr")).toBe("12,5 km");
    expect(formatDistance(3040, "ar")).toBe("3,0 كم");
  });

  it("rounds a boundary value up rather than printing 1000 m", () => {
    expect(formatDistance(999.7, "fr")).toBe("1,0 km");
  });

  it("never prints NaN or a negative distance", () => {
    expect(formatDistance(Number.NaN, "fr")).toBe("0 m");
    expect(formatDistance(-20, "fr")).toBe("0 m");
  });
});

describe("formatEta", () => {
  it("rounds to whole minutes", () => {
    expect(formatEta(0, "fr")).toBe("0 min");
    expect(formatEta(29, "fr")).toBe("0 min");
    expect(formatEta(89, "fr")).toBe("1 min");
    expect(formatEta(600, "fr")).toBe("10 min");
    expect(formatEta(240, "ar")).toBe("4 د");
  });

  it("never prints NaN", () => {
    expect(formatEta(Number.NaN, "fr")).toBe("0 min");
  });
});

describe("formatMoney", () => {
  it("writes whole dinars, grouped with spaces and the local label", () => {
    // The phone showed "2.176,2 DZD": dot grouping, a decimal nobody hands over, ISO in Arabic.
    expect(formatMoney(217620, "DZD", "ar")).toBe("2 176\u00A0دج");
    expect(formatMoney(218430, "DZD", "fr")).toBe("2 184\u00A0DA");
    expect(formatMoney(4500, "DZD", "ar")).toBe("45\u00A0دج");
    expect(formatMoney(0, "DZD", "fr")).toBe("0\u00A0DA");
  });

  it("rounds centimes to the dinar a provider actually receives", () => {
    expect(formatMoney(218449, "DZD", "fr")).toBe("2 184\u00A0DA");
  });

  it("keeps an unknown currency's ISO code rather than inventing a label", () => {
    expect(formatMoney(1000, "USD", "fr")).toBe("10\u00A0USD");
  });
});

describe("formatPercent", () => {
  it("turns the API's fraction into the local percent sign", () => {
    expect(formatPercent(0.8, "ar")).toBe("80\u00A0٪");
    expect(formatPercent(0.8571, "fr")).toBe("86\u00A0%");
    expect(formatPercent(1, "fr")).toBe("100\u00A0%");
  });

  it("prints an em dash below the sample floor, never a zero", () => {
    // The API sends null under five events; showing "0 %" would be a claim the data cannot support.
    expect(formatPercent(null, "ar")).toBe("—");
    expect(formatPercent(Number.NaN, "fr")).toBe("—");
  });

  it("clamps a malformed fraction instead of printing 140 %", () => {
    expect(formatPercent(-0.2, "fr")).toBe("0\u00A0%");
    expect(formatPercent(1.4, "fr")).toBe("100\u00A0%");
  });
});
