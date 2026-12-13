/**
 * The geometry the navigation screen needs, in metres and degrees.
 *
 * WHY IT IS TESTED SEPARATELY: off-route detection and arrival are decisions that move a job's state.
 * A sign error in a bearing, or metres where degrees were expected, would either re-route a driver who
 * is on the road or claim an arrival they have not made. Pure arithmetic here, tested in node.
 *
 * TOTAL, NOT THROWING: these functions are called from render and from GPS callbacks with values that
 * may be missing — no fix yet, an accept answer from an older API without `destination`, a route
 * response without geometry. `undefined.lat` in a haversine was a render crash on a real phone
 * (`Cannot read property 'lat' of undefined`, ActiveJobScreen → distanceMeters). Every function here
 * now validates its inputs and returns a sentinel (`NaN` / `Infinity` / zero projection) instead of
 * throwing; callers decide what "unknown" means for the user.
 *
 * Geometry points are `[lng, lat]`, the order GeoJSON, OSRM and MapLibre use. Single points are
 * `{lat, lng}`, the order the API's GeoPoint uses.
 */

export interface Point {
  readonly lat: number;
  readonly lng: number;
}

export type PointLike = Point | null | undefined;
export type Coordinate = readonly [number, number];

const EARTH_RADIUS_METERS = 6_371_008.8;

const radians = (degrees: number): number => (degrees * Math.PI) / 180;

/** A usable `{lat, lng}`: an object with finite, in-range numbers. */
export function isPoint(value: unknown): value is Point {
  if (typeof value !== "object" || value === null) return false;
  const point = value as { readonly lat?: unknown; readonly lng?: unknown };
  return (
    typeof point.lat === "number" &&
    Number.isFinite(point.lat) &&
    Math.abs(point.lat) <= 90 &&
    typeof point.lng === "number" &&
    Number.isFinite(point.lng) &&
    Math.abs(point.lng) <= 180
  );
}

/** A usable `[lng, lat]` pair, for geometry drawn by the map or walked by the off-route check. */
export function isCoordinate(value: unknown): value is Coordinate {
  return (
    Array.isArray(value) &&
    value.length >= 2 &&
    typeof value[0] === "number" &&
    Number.isFinite(value[0]) &&
    Math.abs(value[0]) <= 180 &&
    typeof value[1] === "number" &&
    Number.isFinite(value[1]) &&
    Math.abs(value[1]) <= 90
  );
}

/** Great-circle distance in metres (haversine); `NaN` when either point is missing or invalid. */
export function distanceMeters(a: PointLike, b: PointLike): number {
  if (!isPoint(a) || !isPoint(b)) return Number.NaN;
  const dLat = radians(b.lat - a.lat);
  const dLng = radians(b.lng - a.lng);
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(radians(a.lat)) * Math.cos(radians(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * EARTH_RADIUS_METERS * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** Compass bearing from `a` to `b`, degrees clockwise from north (0..360); `NaN` when invalid. */
export function bearingDegrees(a: PointLike, b: PointLike): number {
  if (!isPoint(a) || !isPoint(b)) return Number.NaN;
  const lat1 = radians(a.lat);
  const lat2 = radians(b.lat);
  const dLng = radians(b.lng - a.lng);
  const y = Math.sin(dLng) * Math.cos(lat2);
  const x = Math.cos(lat1) * Math.sin(lat2) - Math.sin(lat1) * Math.cos(lat2) * Math.cos(dLng);
  return ((Math.atan2(y, x) * 180) / Math.PI + 360) % 360;
}

function toPoint(coordinate: Coordinate): Point {
  return { lat: coordinate[1], lng: coordinate[0] };
}

/** Distance from a point to one segment, in metres, using a local flat-earth projection. */
function distanceToSegment(point: Point, start: Point, end: Point): number {
  const latScale = 111_320;
  const lngScale = 111_320 * Math.cos(radians(point.lat));
  const px = (point.lng - start.lng) * lngScale;
  const py = (point.lat - start.lat) * latScale;
  const ex = (end.lng - start.lng) * lngScale;
  const ey = (end.lat - start.lat) * latScale;
  const lengthSquared = ex * ex + ey * ey;
  const t = lengthSquared === 0 ? 0 : Math.max(0, Math.min(1, (px * ex + py * ey) / lengthSquared));
  const dx = px - ex * t;
  const dy = py - ey * t;
  return Math.sqrt(dx * dx + dy * dy);
}

/**
 * The shortest distance from a point to a polyline, in metres.
 *
 * `Infinity` when the point or the geometry is missing/malformed. That is the honest answer: an
 * unknown line cannot be "0 m away", and treating it as on-route would silently disable re-routing.
 */
export function distanceToPolyline(
  point: PointLike,
  line: readonly Coordinate[] | null | undefined,
): number {
  if (!isPoint(point) || line === null || line === undefined || line.length === 0) {
    return Number.POSITIVE_INFINITY;
  }
  if (line.length === 1) {
    const only = line[0];
    return isCoordinate(only) ? distanceMeters(point, toPoint(only)) : Number.POSITIVE_INFINITY;
  }
  let best = Number.POSITIVE_INFINITY;
  for (let index = 1; index < line.length; index += 1) {
    const start = line[index - 1];
    const end = line[index];
    if (!isCoordinate(start) || !isCoordinate(end)) return Number.POSITIVE_INFINITY;
    best = Math.min(best, distanceToSegment(point, toPoint(start), toPoint(end)));
  }
  return best;
}

export interface Projection {
  /** Index of the segment's first vertex, clamped to `[0, line.length - 2]`. */
  readonly segmentIndex: number;
  /** Position along that segment, 0..1. */
  readonly t: number;
  /** Distance from the polyline's start to the projected point, in metres. */
  readonly alongMeters: number;
}

const NO_PROJECTION: Projection = { segmentIndex: 0, t: 0, alongMeters: 0 };

/**
 * Project a point onto a polyline: which segment, how far along it, and how far along the whole line.
 *
 * This is what the manoeuvre banner uses to know which steps are still ahead. Missing geometry or a
 * missing position yields the zero projection; no caller has to guard the call.
 */
export function projectOnPolyline(
  point: PointLike,
  line: readonly Coordinate[] | null | undefined,
): Projection {
  if (!isPoint(point) || line === null || line === undefined || line.length < 2) {
    return NO_PROJECTION;
  }
  let best: Projection | null = null;
  let bestDistance = Number.POSITIVE_INFINITY;
  let cumulative = 0;

  for (let index = 1; index < line.length; index += 1) {
    const startCoordinate = line[index - 1];
    const endCoordinate = line[index];
    if (!isCoordinate(startCoordinate) || !isCoordinate(endCoordinate)) {
      return NO_PROJECTION;
    }
    const start = toPoint(startCoordinate);
    const end = toPoint(endCoordinate);
    const segmentLength = distanceMeters(start, end);

    const latScale = 111_320;
    const lngScale = 111_320 * Math.cos(radians(point.lat));
    const ex = (end.lng - start.lng) * lngScale;
    const ey = (end.lat - start.lat) * latScale;
    const px = (point.lng - start.lng) * lngScale;
    const py = (point.lat - start.lat) * latScale;
    const lengthSquared = ex * ex + ey * ey;
    const t =
      lengthSquared === 0 ? 0 : Math.max(0, Math.min(1, (px * ex + py * ey) / lengthSquared));
    const distance = distanceToSegment(point, start, end);

    if (distance < bestDistance) {
      bestDistance = distance;
      best = {
        segmentIndex: index - 1,
        t,
        alongMeters: cumulative + segmentLength * t,
      };
    }
    cumulative += segmentLength;
  }
  return best ?? NO_PROJECTION;
}

/** Total length of a polyline, in metres. Missing or malformed entries contribute nothing. */
export function polylineLength(line: readonly Coordinate[] | null | undefined): number {
  if (line === null || line === undefined) return 0;
  let total = 0;
  for (let index = 1; index < line.length; index += 1) {
    const start = line[index - 1];
    const end = line[index];
    if (!isCoordinate(start) || !isCoordinate(end)) continue;
    total += distanceMeters(toPoint(start), toPoint(end));
  }
  return total;
}
