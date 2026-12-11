/**
 * The geometry the navigation screen needs, in metres and degrees.
 *
 * WHY IT IS TESTED SEPARATELY: off-route detection and arrival are decisions that move a job's state.
 * A sign error in a bearing, or metres where degrees were expected, would either re-route a driver who
 * is on the road or claim an arrival they have not made. Pure arithmetic here, tested in node.
 *
 * Geometry points are `[lng, lat]`, the order GeoJSON, OSRM and MapLibre use. Single points are
 * `{lat, lng}`, the order the API's GeoPoint uses.
 */

export interface Point {
  readonly lat: number;
  readonly lng: number;
}

const EARTH_RADIUS_METERS = 6_371_008.8;

const radians = (degrees: number): number => (degrees * Math.PI) / 180;

/** Great-circle distance in metres (haversine). */
export function distanceMeters(a: Point, b: Point): number {
  const dLat = radians(b.lat - a.lat);
  const dLng = radians(b.lng - a.lng);
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(radians(a.lat)) * Math.cos(radians(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * EARTH_RADIUS_METERS * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** Compass bearing from `a` to `b`, degrees clockwise from north (0..360). */
export function bearingDegrees(a: Point, b: Point): number {
  const lat1 = radians(a.lat);
  const lat2 = radians(b.lat);
  const dLng = radians(b.lng - a.lng);
  const y = Math.sin(dLng) * Math.cos(lat2);
  const x = Math.cos(lat1) * Math.sin(lat2) - Math.sin(lat1) * Math.cos(lat2) * Math.cos(dLng);
  return ((Math.atan2(y, x) * 180) / Math.PI + 360) % 360;
}

function toPoint(coordinate: readonly [number, number]): Point {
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

/** The shortest distance from a point to a polyline, in metres. An empty line is infinite. */
export function distanceToPolyline(
  point: Point,
  line: readonly (readonly [number, number])[],
): number {
  if (line.length === 0) return Number.POSITIVE_INFINITY;
  if (line.length === 1) {
    const only = line[0];
    return only === undefined ? Number.POSITIVE_INFINITY : distanceMeters(point, toPoint(only));
  }
  let best = Number.POSITIVE_INFINITY;
  for (let index = 1; index < line.length; index += 1) {
    const start = line[index - 1];
    const end = line[index];
    if (start === undefined || end === undefined) continue;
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

/**
 * Project a point onto a polyline: which segment, how far along it, and how far along the whole line.
 *
 * This is what the manoeuvre banner uses to know which steps are still ahead, and what the arrival
 * check would need if it were measured along the road rather than straight-line.
 */
export function projectOnPolyline(
  point: Point,
  line: readonly (readonly [number, number])[],
): Projection {
  if (line.length < 2) return { segmentIndex: 0, t: 0, alongMeters: 0 };
  let best: Projection = { segmentIndex: 0, t: 0, alongMeters: 0 };
  let bestDistance = Number.POSITIVE_INFINITY;
  let cumulative = 0;

  for (let index = 1; index < line.length; index += 1) {
    const startCoordinate = line[index - 1];
    const endCoordinate = line[index];
    if (startCoordinate === undefined || endCoordinate === undefined) continue;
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
  return best;
}

/** Total length of a polyline, in metres. */
export function polylineLength(line: readonly (readonly [number, number])[]): number {
  let total = 0;
  for (let index = 1; index < line.length; index += 1) {
    const start = line[index - 1];
    const end = line[index];
    if (start === undefined || end === undefined) continue;
    total += distanceMeters(toPoint(start), toPoint(end));
  }
  return total;
}
