/**
 * The month's arithmetic, and the cells' order.
 *
 * WHAT THESE GUARD is the one place this app derives a value the server will reject if it is wrong:
 * the month is `YYYY-MM` and nothing else. A month formatted with a locale would be `11/2026` in
 * French, which the earnings route answers with a 400 — a screen that worked yesterday because the
 * developer's phone was in English.
 */

import { describe, expect, it } from "vitest";
import {
  currentMonth,
  formatDayMonth,
  formatMinorUnits,
  isEmptyMonth,
  isLaterMonth,
  previousMonth,
  rankedCells,
} from "./history";

describe("the month", () => {
  it("is spelled the way the API accepts it", () => {
    // UTC, deliberately: the API's window is [from, to) in UTC, so a provider east of UTC would
    // otherwise be shown a different month than the server summed.
    expect(currentMonth(new Date(Date.UTC(2026, 10, 17, 23, 30)))).toBe("2026-11");
    expect(currentMonth(new Date(Date.UTC(2026, 0, 1, 0, 0)))).toBe("2026-01");
  });

  it("moves back a whole month, across the year boundary", () => {
    expect(previousMonth("2026-11")).toBe("2026-10");
    expect(previousMonth("2026-01")).toBe("2025-12");
    expect(previousMonth("2026-10")).toBe("2026-09");
  });

  it("never offers a month later than this one", () => {
    expect(isLaterMonth("2026-12", "2026-11")).toBe(true);
    expect(isLaterMonth("2026-11", "2026-11")).toBe(false);
    expect(isLaterMonth("2026-10", "2026-11")).toBe(false);
  });
});

describe("what the server already computed", () => {
  it("formats a minor-unit amount in the locale, with the currency the API sent", () => {
    // The currency comes with the amount: a total across two currencies would be a number nobody can
    // act on, so the app shows what the API grouped rather than inventing an exchange rate.
    expect(formatMinorUnits(4500, "DZD", "fr")).toBe("45 DA");
    expect(formatMinorUnits(4500, "DZD", "ar")).toBe("45 دج");
  });

  it("calls an empty month an empty history, not a zero", () => {
    expect(
      isEmptyMonth({ month: "2026-11", currency: "DZD", jobCount: 0, totalMinor: 0, items: [] }),
    ).toBe(true);
    expect(
      isEmptyMonth({
        month: "2026-11",
        currency: "DZD",
        jobCount: 1,
        totalMinor: 4500,
        items: [
          {
            requestId: "r",
            completedAt: new Date().toISOString(),
            totalMinor: 4500,
            currency: "DZD",
          },
        ],
      }),
    ).toBe(false);
  });
});

describe("the waiting points", () => {
  it("keeps the server's own ranking", () => {
    // The API orders by request count descending. A no-op sort here is a guard against a future
    // change in that order being invisible — and a re-sort that changed the order would be the app
    // choosing which cell a provider drives to first.
    const suggestions = {
      windowDays: 14,
      cellRadiusMeters: 1100,
      providerClass: "TOW_TRUCK" as const,
      generatedAt: new Date().toISOString(),
      cells: [
        { center: { lat: 36.75, lng: 3.06 }, requests: 5 },
        { center: { lat: 36.75, lng: 3.07 }, requests: 12 },
        { center: { lat: 36.76, lng: 3.06 }, requests: 8 },
      ],
    };

    expect(rankedCells(suggestions).map((cell) => cell.requests)).toEqual([12, 8, 5]);
  });
});

describe("the trip's day", () => {
  it("is the phone's local day, as DD/MM with Latin digits", () => {
    // Noon local, so no timezone can move the date to the day before or after.
    expect(formatDayMonth(new Date(2026, 10, 5, 12).toISOString())).toBe("05/11");
  });

  it("prints an em dash instead of NaN for an unparseable timestamp", () => {
    expect(formatDayMonth("not a date")).toBe("—");
  });
});
