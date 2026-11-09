/**
 * Geospatial helpers.
 *
 * The authoritative distance always comes from self-hosted OSRM (ADR-0011), because a straight line
 * is not the distance a tow truck drives. These helpers exist for the two cases that must work
 * without OSRM: the degraded fallback when routing is unavailable, and cheap pre-filtering of
 * candidates before asking the database.
 */

import type { GeoPoint } from "./types.js";
import { OutOfRangeError } from "./errors.js";

const EARTH_RADIUS_METERS = 6_371_008.8;

const toRadians = (degrees: number): number => (degrees * Math.PI) / 180;

/** Great-circle distance in metres. Used only as the OSRM-unavailable fallback. */
export function haversineMeters(a: GeoPoint, b: GeoPoint): number {
  for (const [label, point] of [
    ["a", a],
    ["b", b],
  ] as const) {
    if (!isValidPoint(point)) {
      throw new OutOfRangeError(`${label} is not a valid WGS84 point: ${JSON.stringify(point)}`);
    }
  }
  const dLat = toRadians(b.lat - a.lat);
  const dLng = toRadians(b.lng - a.lng);
  const lat1 = toRadians(a.lat);
  const lat2 = toRadians(b.lat);
  const h =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLng / 2) * Math.sin(dLng / 2);
  return 2 * EARTH_RADIUS_METERS * Math.asin(Math.min(1, Math.sqrt(h)));
}

export function isValidPoint(point: GeoPoint): boolean {
  return (
    Number.isFinite(point.lat) &&
    Number.isFinite(point.lng) &&
    point.lat >= -90 &&
    point.lat <= 90 &&
    point.lng >= -180 &&
    point.lng <= 180
  );
}

/**
 * Round a point to a coarse grid (~1 km), for idle provider positions (docs/DATA-MODEL.md §11).
 * Minimisation rule: an idle provider's exact position is not needed, so it is not stored.
 */
export function coarsenPoint(point: GeoPoint, decimals = 2): GeoPoint {
  if (!isValidPoint(point)) {
    throw new OutOfRangeError(`cannot coarsen an invalid point: ${JSON.stringify(point)}`);
  }
  const factor = 10 ** decimals;
  return {
    lat: Math.round(point.lat * factor) / factor,
    lng: Math.round(point.lng * factor) / factor,
  };
}

/**
 * A quick bounding-box pre-filter, used to narrow candidates before the spatial query.
 * Returns null when the box is degenerate.
 */
export function boundingBox(
  center: GeoPoint,
  radiusMeters: number,
): {
  minLat: number;
  maxLat: number;
  minLng: number;
  maxLng: number;
} {
  if (!Number.isFinite(radiusMeters) || radiusMeters < 0) {
    throw new OutOfRangeError(
      `radiusMeters must be non-negative, received ${String(radiusMeters)}`,
    );
  }
  const latDelta = (radiusMeters / EARTH_RADIUS_METERS) * (180 / Math.PI);
  // A pole latitude has a cosine of ~0, which would divide by zero; the clamp keeps the box finite.
  const cos = Math.max(1e-12, Math.cos(toRadians(center.lat)));
  const lngDelta = Math.min(180, ((radiusMeters / EARTH_RADIUS_METERS) * (180 / Math.PI)) / cos);
  return {
    minLat: center.lat - latDelta,
    maxLat: center.lat + latDelta,
    minLng: Math.max(-180, center.lng - lngDelta),
    maxLng: Math.min(180, center.lng + lngDelta),
  };
}

/** A point inside a box. */
export function isWithinBox(
  point: GeoPoint,
  box: { minLat: number; maxLat: number; minLng: number; maxLng: number },
): boolean {
  return (
    point.lat >= box.minLat &&
    point.lat <= box.maxLat &&
    point.lng >= box.minLng &&
    point.lng <= box.maxLng
  );
}
