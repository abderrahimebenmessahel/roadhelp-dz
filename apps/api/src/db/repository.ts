/**
 * The database helpers this package shares.
 *
 * Two things live here and nowhere else:
 *
 *  1. **How a point is written.** `node-postgres` has no geography serialiser, so a point is built in
 *     SQL: `ST_SetSRID(ST_MakePoint($1, $2), 4326)::geography`. The coordinates stay parameters and
 *     never become part of the statement text.
 *  2. **How a point is read.** Postgres sends a `geography` column back as a hex-encoded EWKB string
 *     (measured: `0101000020E61000007B14AE47E17A0840…`), which no client library here will decode. So
 *     every SELECT that returns a point asks for `ST_AsGeoJSON(...)` instead and this module parses the
 *     JSON. A hex string that silently becomes a display value is how a coordinate ends up wrong.
 */

import pg from "pg";

/** A WGS84 point as `@roadhelp/shared` represents it. */
export interface LatLng {
  readonly lat: number;
  readonly lng: number;
}

/** The SQL expression that builds a point from two numbered parameters. */
export const POINT_SQL = "ST_SetSRID(ST_MakePoint($1, $2), 4326)::geography";

/**
 * Read a column that was selected as GeoJSON into `{ lat, lng }`.
 *
 * Returns `null` for a null column and throws for anything that is not a GeoJSON Point, because a
 * value that is silently the wrong shape is worse than a loud failure.
 */
export function readGeoJsonPoint(value: unknown): LatLng | null {
  if (value === null || value === undefined) return null;
  const parsed: unknown = typeof value === "string" ? JSON.parse(value) : value;
  if (typeof parsed !== "object" || parsed === null) {
    throw new Error(`expected a GeoJSON Point, received ${JSON.stringify(parsed)}`);
  }
  const object = parsed as { type?: unknown; coordinates?: unknown };
  if (object.type !== "Point" || !Array.isArray(object.coordinates)) {
    throw new Error(`expected a GeoJSON Point, received ${JSON.stringify(parsed)}`);
  }
  const [lng, lat] = object.coordinates as [number, number];
  if (typeof lat !== "number" || typeof lng !== "number") {
    throw new Error(
      `a GeoJSON Point must have numeric coordinates, received ${JSON.stringify(parsed)}`,
    );
  }
  return { lat, lng };
}

/**
 * Read a polygon column that was selected as GeoJSON.
 *
 * A provider's coverage area is a polygon; it is read here rather than at each call site so a decode
 * bug is one bug.
 */
export function readGeoJsonPolygon(value: unknown): LatLng[] | null {
  if (value === null || value === undefined) return null;
  const parsed: unknown = typeof value === "string" ? JSON.parse(value) : value;
  if (typeof parsed !== "object" || parsed === null) return null;
  const object = parsed as { type?: unknown; coordinates?: unknown };
  if (object.type !== "Polygon" || !Array.isArray(object.coordinates)) {
    throw new Error(`expected a GeoJSON Polygon, received ${JSON.stringify(parsed)}`);
  }
  const ring = (object.coordinates as number[][][])[0] ?? [];
  return ring
    .filter((pair): pair is [number, number] => Array.isArray(pair) && pair.length >= 2)
    .map(([lng, lat]) => ({ lat, lng }));
}

/** The pool factory, so a test can supply its own connection string. */
export function createPool(connectionString: string, options: pg.PoolConfig = {}): pg.Pool {
  const pool = new pg.Pool({
    connectionString,
    max: Number(process.env["PG_POOL_MAX"] ?? 10),
    idleTimeoutMillis: 30_000,
    // A connection that cannot be established in 10 s is a configuration error, not a slow start.
    connectionTimeoutMillis: 10_000,
    ...options,
  });
  pool.on("error", () => {
    // An idle client error reaches every caller of the pool; surfacing it here rather than as an
    // uncaught event keeps a transient network failure from crashing the process.
  });
  return pool;
}
