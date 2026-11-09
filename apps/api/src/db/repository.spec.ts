import { describe, expect, it } from "vitest";
import { readGeoJsonPoint, readGeoJsonPolygon } from "./repository.js";

describe("readGeoJsonPoint", () => {
  it("reads the GeoJSON PostGIS returns for ST_AsGeoJSON", () => {
    expect(readGeoJsonPoint('{"type":"Point","coordinates":[3.0588,36.7538]}')).toEqual({
      lat: 36.7538,
      lng: 3.0588,
    });
  });

  it("accepts an already-parsed object, so a caller need not know how it got it", () => {
    expect(readGeoJsonPoint({ type: "Point", coordinates: [5.41, 36.19] })).toEqual({
      lat: 36.19,
      lng: 5.41,
    });
  });

  it("returns null for a null column", () => {
    expect(readGeoJsonPoint(null)).toBeNull();
    expect(readGeoJsonPoint(undefined)).toBeNull();
  });

  it("refuses a geometry that is not a Point, rather than reshaping it", () => {
    expect(() => readGeoJsonPoint('{"type":"LineString","coordinates":[[3,36]]}')).toThrow(
      /GeoJSON Point/,
    );
  });

  it("refuses a Point with non-numeric coordinates", () => {
    expect(() => readGeoJsonPoint({ type: "Point", coordinates: ["3.05", "36.75"] })).toThrow(
      /numeric/,
    );
  });

  it("does not silently decode a hex EWKB string, which is what a raw geography column gives", () => {
    // This is the real shape a raw SELECT of a geography column returns. Parsing it would produce
    // nonsense coordinates, so it must be an error and never a value.
    expect(() => readGeoJsonPoint("0101000020E61000007B14AE47E17A08400000000000604240")).toThrow();
  });
});

describe("readGeoJsonPolygon", () => {
  it("reads the ring of a coverage polygon", () => {
    const polygon = readGeoJsonPolygon(
      '{"type":"Polygon","coordinates":[[[5.4,36.19],[5.5,36.19],[5.5,36.29],[5.4,36.29],[5.4,36.19]]]}',
    );
    expect(polygon).toHaveLength(5);
    expect(polygon?.[0]).toEqual({ lat: 36.19, lng: 5.4 });
  });

  it("returns null for a null column", () => {
    expect(readGeoJsonPolygon(null)).toBeNull();
  });

  it("refuses a Point", () => {
    expect(() => readGeoJsonPolygon('{"type":"Point","coordinates":[3,36]}')).toThrow(
      /GeoJSON Polygon/,
    );
  });
});
