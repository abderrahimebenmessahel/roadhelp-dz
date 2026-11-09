import { describe, expect, it } from "vitest";
import { boundingBox, coarsenPoint, haversineMeters, isWithinBox, isValidPoint } from "./geo.js";
import { OutOfRangeError } from "./errors.js";

const ALGIERS = { lat: 36.7538, lng: 3.0588 };
const ORAN = { lat: 35.6969, lng: -0.6331 };
const CONSTANTINE = { lat: 36.365, lng: 6.6147 };

describe("isValidPoint", () => {
  it("accepts real coordinates", () => {
    expect(isValidPoint(ALGIERS)).toBe(true);
    expect(isValidPoint({ lat: 0, lng: 0 })).toBe(true);
    expect(isValidPoint({ lat: -90, lng: 180 })).toBe(true);
  });

  it("rejects out-of-range and non-finite coordinates", () => {
    expect(isValidPoint({ lat: 91, lng: 0 })).toBe(false);
    expect(isValidPoint({ lat: 0, lng: -181 })).toBe(false);
    expect(isValidPoint({ lat: Number.NaN, lng: 0 })).toBe(false);
    expect(isValidPoint({ lat: Number.POSITIVE_INFINITY, lng: 0 })).toBe(false);
  });
});

describe("haversineMeters", () => {
  it("measures a known distance between Algerian cities", () => {
    const distance = haversineMeters(ALGIERS, ORAN);
    // Algiers to Oran is roughly 350 km as the crow flies.
    expect(distance).toBeGreaterThan(300_000);
    expect(distance).toBeLessThan(400_000);
  });

  it("is zero for the same point", () => {
    expect(haversineMeters(ALGIERS, ALGIERS)).toBe(0);
  });

  it("is symmetric", () => {
    expect(haversineMeters(ALGIERS, CONSTANTINE)).toBeCloseTo(
      haversineMeters(CONSTANTINE, ALGIERS),
      6,
    );
  });

  it("rejects an invalid point rather than returning a number", () => {
    expect(() => haversineMeters(ALGIERS, { lat: 95, lng: 0 })).toThrow(OutOfRangeError);
    expect(() => haversineMeters({ lat: Number.NaN, lng: 0 }, ALGIERS)).toThrow(/is not a valid/);
  });
});

describe("coarsenPoint", () => {
  it("rounds an idle provider's position to roughly a kilometre", () => {
    const coarse = coarsenPoint({ lat: 36.75381, lng: 3.05887 });
    expect(coarse).toEqual({ lat: 36.75, lng: 3.06 });
  });

  it("respects an explicit precision", () => {
    expect(coarsenPoint({ lat: 36.75381, lng: 3.05887 }, 3)).toEqual({ lat: 36.754, lng: 3.059 });
  });

  it("rejects an invalid point", () => {
    expect(() => coarsenPoint({ lat: 200, lng: 0 })).toThrow(OutOfRangeError);
  });
});

describe("boundingBox", () => {
  it("contains a point inside the radius and excludes a point outside", () => {
    const box = boundingBox(ALGIERS, 20_000);
    expect(isWithinBox({ lat: 36.8, lng: 3.1 }, box)).toBe(true);
    expect(isWithinBox(ORAN, box)).toBe(false);
    expect(isWithinBox({ lat: 37.2, lng: 3.0 }, box)).toBe(false);
  });

  it("clamps longitude at the antimeridian instead of wrapping", () => {
    const box = boundingBox({ lat: 0, lng: 179.5 }, 30_000);
    expect(box.maxLng).toBeLessThanOrEqual(180);
    expect(box.minLng).toBeGreaterThanOrEqual(-180);
  });

  it("rejects a negative radius", () => {
    expect(() => boundingBox(ALGIERS, -1)).toThrow(OutOfRangeError);
  });
});

describe("boundingBox at the poles", () => {
  it("clamps longitude rather than dividing by a cosine of zero", () => {
    const box = boundingBox({ lat: 90, lng: 0 }, 20_000);
    expect(box.maxLng).toBeLessThanOrEqual(180);
    expect(box.minLng).toBeGreaterThanOrEqual(-180);
    // At the pole the longitude spread is degenerate, so the box is a full meridian range.
    expect(box.maxLng).toBe(180);
    expect(box.minLng).toBe(-180);
  });
});
