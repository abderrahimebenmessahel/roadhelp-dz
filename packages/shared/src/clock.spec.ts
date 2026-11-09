import { describe, expect, it } from "vitest";
import { algeriaLocalSecondsSinceMidnight, fixedClock, systemClock } from "./clock.js";
import { OutOfRangeError } from "./errors.js";

describe("systemClock", () => {
  it("returns a plausible current instant", () => {
    const before = Date.now();
    const now = systemClock.now().getTime();
    const after = Date.now();
    expect(now).toBeGreaterThanOrEqual(before);
    expect(now).toBeLessThanOrEqual(after);
  });

  it("returns whole seconds", () => {
    expect(Number.isInteger(systemClock.unixSeconds())).toBe(true);
  });
});

describe("fixedClock", () => {
  it("freezes an instant given a Date", () => {
    const at = new Date("2026-11-09T14:02:11Z");
    const clock = fixedClock(at);
    expect(clock.now().toISOString()).toBe("2026-11-09T14:02:11.000Z");
    expect(clock.unixSeconds()).toBe(Math.floor(at.getTime() / 1000));
  });

  it("freezes an instant given unix seconds", () => {
    const clock = fixedClock(1_800_000_000);
    expect(clock.unixSeconds()).toBe(1_800_000_000);
    expect(clock.now().toISOString()).toBe("2027-01-15T08:00:00.000Z");
  });

  it("stays frozen across calls", () => {
    const clock = fixedClock(1_000);
    expect(clock.unixSeconds()).toBe(clock.unixSeconds());
    expect(clock.now().getTime()).toBe(clock.now().getTime());
  });
});

describe("algeriaLocalSecondsSinceMidnight", () => {
  it("converts a UTC instant to UTC+1 local time", () => {
    // 2026-11-09T23:30:00Z is 2026-11-10T00:30:00 local.
    const instant = Math.floor(Date.parse("2026-11-09T23:30:00Z") / 1000);
    const { day, secondsSinceMidnight } = algeriaLocalSecondsSinceMidnight(instant);
    expect(secondsSinceMidnight).toBe(30 * 60);
    const previousDay = Math.floor(Date.parse("2026-11-08T23:30:00Z") / 1000);
    expect(day).toBeGreaterThan(algeriaLocalSecondsSinceMidnight(previousDay).day);
  });

  it("keeps midnight local on the correct side of the UTC boundary", () => {
    const instant = Math.floor(Date.parse("2026-11-09T23:00:00Z") / 1000);
    const { secondsSinceMidnight } = algeriaLocalSecondsSinceMidnight(instant);
    expect(secondsSinceMidnight).toBe(0);
  });

  it("accepts a custom fixed offset", () => {
    const midnightUtc = Math.floor(Date.parse("2026-11-09T00:00:00Z") / 1000);
    expect(algeriaLocalSecondsSinceMidnight(midnightUtc, 0).secondsSinceMidnight).toBe(0);
    expect(algeriaLocalSecondsSinceMidnight(midnightUtc, 3600).secondsSinceMidnight).toBe(3600);
    const noonUtc = Math.floor(Date.parse("2026-11-09T12:00:00Z") / 1000);
    expect(algeriaLocalSecondsSinceMidnight(noonUtc, 0).secondsSinceMidnight).toBe(12 * 3600);
  });

  it("rejects a non-integer instant or an absurd offset", () => {
    const instant = 1_800_000_000;
    expect(() => algeriaLocalSecondsSinceMidnight(1.5)).toThrow(OutOfRangeError);
    expect(() => algeriaLocalSecondsSinceMidnight(instant, 90_000)).toThrow(OutOfRangeError);
    expect(() => algeriaLocalSecondsSinceMidnight(instant, -90_000)).toThrow(OutOfRangeError);
  });
});
