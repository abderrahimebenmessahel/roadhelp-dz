/**
 * Tile geometry: mercator projection into a tile, and line/polygon clipping.
 *
 * Kept separate from the PMTiles writer because it is the one part of the pipeline with real maths
 * in it, and it is unit-tested on its own (see the spec beside this file). geojson-vt was tried for
 * this and abandoned: its index dropped whole features at the zooms this archive needs, silently,
 * and "silently dropped geometry" is not a property a map pipeline can have.
 *
 * The projection is the standard web-mercator tile mapping — the same one OSM tiles use — so the
 * archive is not a proprietary container: any MVT reader can open these tiles.
 */

/** The world square in mercator units: -20037508.342789244 .. 20037508.342789244. */
const WORLD = 20037508.342789244;
const TILE_SIZE_PX = 4096;

/**
 * The mercator fraction of the world, for a latitude: 0 at the north pole, 1 at the south.
 *
 * `Math.tan(Math.PI / 4 + latRad / 2)` — the half-angle is load-bearing. Writing
 * `Math.tan(Math.PI / 4 + latRad)` (forgetting the `/2`) nearly doubles every latitude, which moves
 * a tile by a row or two and turns a "tile not found" into a bug that looks like a missing feature.
 */
function mercatorFraction(lat) {
  const clamped = Math.max(-85.05112878, Math.min(85.05112878, lat));
  const latRad = (clamped * Math.PI) / 180;
  return Math.log(Math.tan(Math.PI / 4 + latRad / 2)) / Math.PI;
}

/**
 * Every tile of a box at one zoom level, as [x, y, z].
 *
 * Written here rather than with `@mapbox/tile-cover`, because that library returns tiles at ONE zoom
 * per call (empirically the maximum), so a multi-zoom archive needed a call per zoom per feature —
 * 1.4 million calls for this region. A bbox-to-tiles loop is the same maths in ~10 lines, and it is
 * unit-tested next to this file.
 *
 * The box is a SUPERSET of the tiles a feature actually crosses (a diagonal road also claims the
 * tiles in its bounding box); the clipping in this module removes what the feature does not touch,
 * and every tileset does the same thing at tile edges.
 */
export function tileRange(box, z, maxTilesPerZoom = 4096) {
  const n = 2 ** z;
  if (!Number.isInteger(z) || z < 0 || z > 22) return [];
  const west = Math.max(0, Math.floor(((box.minLng + 180) / 360) * n));
  const east = Math.min(n - 1, Math.floor(((box.maxLng + 180) / 360) * n));
  // y grows southwards, so the north edge comes from the larger latitude.
  const north = Math.max(0, Math.floor(((1 - mercatorFraction(box.maxLat)) / 2) * n));
  const south = Math.min(n - 1, Math.floor(((1 - mercatorFraction(box.minLat)) / 2) * n));
  if (east < west || south < north) return [];

  const tiles = [];
  for (let x = west; x <= east; x += 1) {
    for (let y = north; y <= south; y += 1) {
      tiles.push([x, y, z]);
      if (tiles.length >= maxTilesPerZoom) return tiles;
    }
  }
  return tiles;
}

/**
 * The tile a point belongs to, at a zoom level.
 *
 * The one place the mercator maths is inverted, so the verifier and the builder agree on which tile
 * "Sétif's centre" is. The longitude mapping is linear (x = (lng + 180) / 360), which is why a
 * linear interpolation between a bounding box's min and max longitude is wrong: the bbox does not
 * span the world, and the fraction is measured from -180, not from minLng.
 */
export function tileForPoint(lat, lng, z) {
  const n = 2 ** z;
  const x = Math.min(n - 1, Math.max(0, Math.floor(((lng + 180) / 360) * n)));
  const y = Math.min(n - 1, Math.max(0, Math.floor(((1 - mercatorFraction(lat)) / 2) * n)));
  return { x, y };
}

/** The bounding box of a GeoJSON geometry's coordinates. */
export function geometryBox(geometry) {
  let minLng = Number.POSITIVE_INFINITY;
  let minLat = Number.POSITIVE_INFINITY;
  let maxLng = Number.NEGATIVE_INFINITY;
  let maxLat = Number.NEGATIVE_INFINITY;
  for (const [lng, lat] of coordinatePairs(geometry)) {
    if (lng < minLng) minLng = lng;
    if (lng > maxLng) maxLng = lng;
    if (lat < minLat) minLat = lat;
    if (lat > maxLat) maxLat = lat;
  }
  if (minLng > maxLng || minLat > maxLat) return null;
  return { minLng, minLat, maxLng, maxLat };
}

function coordinatePairs(node, out = []) {
  if (Array.isArray(node)) {
    if (typeof node[0] === "number") {
      out.push([node[0], node[1]]);
      return out;
    }
    for (const child of node) coordinatePairs(child, out);
    return out;
  }
  if (typeof node === "object" && node !== null && node.coordinates) {
    return coordinatePairs(node.coordinates, out);
  }
  return out;
}

/** Longitude to mercator X. */
function projectX(lng) {
  return (lng * WORLD) / 180;
}

/**
 * Latitude to mercator Y.
 *
 * `WORLD / Math.PI` is the earth's radius in the same units as the spherical mercator's half-width,
 * not `WORLD` itself — forgetting the division puts every feature 0.69 decades away from its tile,
 * which shows up as "no tiles were produced" rather than as a mis-placed pin. Written down because
 * that is exactly how it failed.
 */
export function projectY(lat) {
  const clamped = Math.max(-85.05112878, Math.min(85.05112878, lat));
  const latRad = (clamped * Math.PI) / 180;
  return (WORLD / Math.PI) * Math.log(Math.tan(Math.PI / 4 + latRad / 2));
}

/** The mercator bounds of one tile, in world units. */
function tileBounds(z, x, y) {
  const n = 2 ** z;
  const unit = (2 * WORLD) / n;
  return {
    west: -WORLD + x * unit,
    east: -WORLD + (x + 1) * unit,
    // y=0 is the north edge of the world map, so y grows southwards.
    north: WORLD - y * unit,
    south: WORLD - (y + 1) * unit,
  };
}

/** A projected point, or null when it falls outside the tile by more than the tolerance. */
export function projectPoint(coordinates, z, x, y, extent = TILE_SIZE_PX) {
  const [lng, lat] = coordinates;
  if (typeof lng !== "number" || typeof lat !== "number") return null;
  const bounds = tileBounds(z, x, y);
  const mx = projectX(lng);
  const my = projectY(lat);
  const px = ((mx - bounds.west) / (bounds.east - bounds.west)) * extent;
  const py = ((bounds.north - my) / (bounds.north - bounds.south)) * extent;
  if (px < 0 || px > extent || py < 0 || py > extent) return null;
  return { x: round(px), y: round(py) };
}

/** Project a whole ring into tile coordinates, without clipping. */
export function projectRing(coordinates, z, x, y, extent = TILE_SIZE_PX) {
  const out = [];
  for (const coordinate of coordinates) {
    const projected = projectPoint(coordinate, z, x, y, extent);
    out.push(projected === null ? [NaN, NaN] : [projected.x, projected.y]);
  }
  return out;
}

/**
 * Clip a projected ring to the tile, as a flat `[x0, y0, x1, y1, …]` array.
 *
 * Cohen–Sutherland per segment: for a road that crosses a tile boundary this keeps the part inside
 * and drops the rest, which is what a vector tile is. A segment entirely outside contributes
 * nothing. Returns null when nothing survives.
 */
export function clipGeometry(ring, extent = TILE_SIZE_PX) {
  const flat = [];
  for (let index = 0; index < ring.length - 1; index += 1) {
    const from = ring[index];
    const to = ring[index + 1];
    if (from === undefined || to === undefined) continue;
    const clipped = clipSegment(from, to, extent);
    if (clipped === null) continue;
    flat.push(...clipped);
  }
  return flat.length === 0 ? null : flat;
}

/** One segment, clipped to the tile. Returns null when the segment is wholly outside. */
function clipSegment(from, to, extent) {
  const x0 = from[0];
  const y0 = from[1];
  const x1 = to[0];
  const y1 = to[1];
  if (!isFinite(x0) || !isFinite(y0) || !isFinite(x1) || !isFinite(y1)) return null;
  if (isInside(x0, y0, extent) && isInside(x1, y1, extent)) return [x0, y0, x1, y1];
  // Liang–Barsky clamps the segment to the tile rectangle; null means nothing of it survives.
  return liangBarsky(x0, y0, x1, y1, extent);
}

function isInside(x, y, extent) {
  return x >= 0 && x <= extent && y >= 0 && y <= extent;
}

/** Liang–Barsky clipping against an axis-aligned rectangle [0, extent]². */
function liangBarsky(x0, y0, x1, y1, extent) {
  const dx = x1 - x0;
  const dy = y1 - y0;
  const p = [-dx, dx, -dy, dy];
  const q = [x0, extent - x0, y0, extent - y0];
  let u0 = 0;
  let u1 = 1;
  for (let index = 0; index < 4; index += 1) {
    const pi = p[index];
    const qi = q[index];
    if (pi === undefined || qi === undefined) continue;
    if (pi === 0) {
      if (qi < 0) return null; // parallel and outside
      continue;
    }
    const r = qi / pi;
    if (pi < 0) {
      if (r > u1) return null;
      if (r > u0) u0 = r;
    } else {
      if (r < u0) return null;
      if (r < u1) u1 = r;
    }
  }
  return [x0 + u0 * dx, y0 + u0 * dy, x0 + u1 * dx, y0 + u1 * dy];
}

function round(value) {
  return Math.round(value * 100) / 100;
}
