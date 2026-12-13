/**
 * Geometry for navigation decisions.
 *
 * A wrong sign or a degrees/metres mix-up either re-routes a driver who is on the road or claims an
 * arrival they have not made; these are the numbers those decisions rest on.
 */

import { describe, expect, it } from "vitest";
import {
  bearingDegrees,
  distanceMeters,
  distanceToPolyline,
  isCoordinate,
  isPoint,
  polylineLength,
  projectOnPolyline,
} from "./geo";

const SETIF = { lat: 36.19, lng: 5.41 };
/** Three points ~111 m apart north, then ~111 m east. */
const LINE: readonly (readonly [number, number])[] = [
  [5.41, 36.19],
  [5.41, 36.191],
  [5.4118, 36.191],
];

describe("distanceMeters", () => {
  it("measures a known short step", () => {
    // 0.001 degrees of latitude is ~111.2 m.
    expect(distanceMeters(SETIF, { lat: 36.191, lng: 5.41 })).toBeGreaterThan(110);
    expect(distanceMeters(SETIF, { lat: 36.191, lng: 5.41 })).toBeLessThan(112);
  });

  it("is zero for the same point", () => {
    expect(distanceMeters(SETIF, SETIF)).toBe(0);
  });
});

describe("bearingDegrees", () => {
  it("knows north, east and south", () => {
    expect(bearingDegrees(SETIF, { lat: 36.2, lng: 5.41 })).toBeCloseTo(0, 1);
    expect(bearingDegrees(SETIF, { lat: 36.19, lng: 5.42 })).toBeCloseTo(90, 0);
    expect(bearingDegrees(SETIF, { lat: 36.18, lng: 5.41 })).toBeCloseTo(180, 1);
  });
});

describe("polyline maths", () => {
  it("measures the line's length", () => {
    expect(polylineLength(LINE)).toBeGreaterThan(220);
    expect(polylineLength(LINE)).toBeLessThan(275);
  });

  it("projects a point onto the nearest segment", () => {
    const projection = projectOnPolyline({ lat: 36.1905, lng: 5.41 }, LINE);
    expect(projection.segmentIndex).toBe(0);
    expect(projection.t).toBeCloseTo(0.5, 1);
    expect(projection.alongMeters).toBeGreaterThan(50);
    expect(projection.alongMeters).toBeLessThan(60);
  });

  it("measures how far a point is from the line", () => {
    // ~55 m east of the first segment.
    const off = distanceToPolyline({ lat: 36.1905, lng: 5.4106 }, LINE);
    expect(off).toBeGreaterThan(50);
    const on = distanceToPolyline({ lat: 36.1905, lng: 5.41 }, LINE);
    expect(on).toBeLessThan(2);
  });

  it("returns infinity for an empty line", () => {
    expect(distanceToPolyline(SETIF, [])).toBe(Number.POSITIVE_INFINITY);
  });
});

describe("total over missing data", () => {
  // The real crash: ActiveJobScreen called distanceMeters(position, undefined) before the first fix
  // or with an accept answer that had no destination. Throw-free sentinels are the contract.
  it("returns NaN for a missing or malformed point instead of throwing", () => {
    expect(Number.isNaN(distanceMeters(undefined, SETIF))).toBe(true);
    expect(Number.isNaN(distanceMeters(SETIF, null))).toBe(true);
    expect(Number.isNaN(distanceMeters({ lat: Number.NaN, lng: 5.41 }, SETIF))).toBe(true);
    expect(distanceMeters({ lat: 91, lng: 5.41 }, SETIF)).toBe(Number.NaN);
    expect(Number.isNaN(bearingDegrees(undefined, undefined))).toBe(true);
  });

  it("returns infinity when the line or one of its points cannot be read", () => {
    const malformed = [[5.41, 36.19], [5.41]] as unknown as readonly (readonly [number, number])[];
    expect(distanceToPolyline(SETIF, undefined)).toBe(Number.POSITIVE_INFINITY);
    expect(distanceToPolyline(undefined, LINE)).toBe(Number.POSITIVE_INFINITY);
    expect(distanceToPolyline(SETIF, malformed)).toBe(Number.POSITIVE_INFINITY);
  });

  it("returns a zero projection and zero length instead of throwing", () => {
    expect(projectOnPolyline(undefined, LINE)).toEqual({
      segmentIndex: 0,
      t: 0,
      alongMeters: 0,
    });
    expect(projectOnPolyline(SETIF, [])).toEqual({
      segmentIndex: 0,
      t: 0,
      alongMeters: 0,
    });
    expect(projectOnPolyline(SETIF, [[5.41, 36.19]])).toEqual({
      segmentIndex: 0,
      t: 0,
      alongMeters: 0,
    });
    expect(polylineLength(undefined)).toBe(0);
    expect(polylineLength([])).toBe(0);
  });

  it("recognises a usable point, a missing one and a wrong-type one", () => {
    expect(isPoint(SETIF)).toBe(true);
    expect(isPoint({ lat: "36.19", lng: 5.41 })).toBe(false);
    expect(isPoint({ lat: 36.19 })).toBe(false);
    expect(isPoint(null)).toBe(false);
    expect(isCoordinate([5.41, 36.19])).toBe(true);
    expect(isCoordinate([5.41])).toBe(false);
    expect(isCoordinate([300, 36.19])).toBe(false);
  });
});
