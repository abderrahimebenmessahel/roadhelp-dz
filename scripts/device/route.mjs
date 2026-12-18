/**
 * OSRM route sampling for `pnpm emulator:drive`.
 *
 * The emulator's mock location moves along the REAL road route from the pickup to the destination,
 * at the chosen speed. This module fetches the route from the self-hosted OSRM (never the public demo
 * server, AGENTS.md §4), walks the GeoJSON polyline by distance and returns one point per interval so
 * the PowerShell script only has to sleep and `adb emu geo fix` each point.
 *
 * Pure functions are exported so the arithmetic is unit-tested without an emulator or OSRM.
 */

import { fileURLToPath } from "node:url";
import { resolve } from "node:path";

export const DEFAULT_OSRM_BASE = "http://127.0.0.1:5000";

/** Great-circle distance in metres between two {lat, lng} points. */
export function haversineMeters(from, to) {
  const radius = 6_371_000;
  const toRad = (degrees) => (degrees * Math.PI) / 180;
  const dLat = toRad(to.lat - from.lat);
  const dLng = toRad(to.lng - from.lng);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(from.lat)) * Math.cos(toRad(to.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * radius * Math.asin(Math.min(1, Math.sqrt(a)));
}

/** Convert OSRM GeoJSON [lng, lat] pairs into {lat, lng} and cumulative distances. */
export function buildRouteMetrics(coordinates) {
  const points = coordinates.map(([lng, lat]) => ({ lat: Number(lat), lng: Number(lng) }));
  if (points.length === 0) {
    throw new Error("OSRM route has no coordinates");
  }
  const cumulative = [0];
  for (let index = 1; index < points.length; index += 1) {
    cumulative.push(cumulative[index - 1] + haversineMeters(points[index - 1], points[index]));
  }
  return { points, cumulative, totalMeters: cumulative[cumulative.length - 1] };
}

/** The point at `distanceMeters` along the polyline (clamped to the ends). */
export function pointAtDistance(points, cumulative, distanceMeters) {
  const total = cumulative[cumulative.length - 1];
  if (distanceMeters <= 0 || total === 0) return points[0];
  if (distanceMeters >= total) return points[points.length - 1];
  let low = 0;
  let high = cumulative.length - 1;
  while (low + 1 < high) {
    const middle = Math.floor((low + high) / 2);
    if (cumulative[middle] <= distanceMeters) low = middle;
    else high = middle;
  }
  const start = points[low];
  const end = points[low + 1];
  const segment = cumulative[low + 1] - cumulative[low];
  const fraction = segment === 0 ? 0 : (distanceMeters - cumulative[low]) / segment;
  return {
    lat: start.lat + (end.lat - start.lat) * fraction,
    lng: start.lng + (end.lng - start.lng) * fraction,
  };
}

/**
 * One sample per interval, starting at the pickup and ending exactly at the destination.
 * Speed is km/h; duration is computed from the route distance at that constant speed.
 */
export function buildDriveSchedule(points, cumulative, speedKmh, intervalMs = 1000) {
  if (!Number.isFinite(speedKmh) || speedKmh <= 0) {
    throw new Error(`speed must be a positive number of km/h, received ${String(speedKmh)}`);
  }
  if (!Number.isInteger(intervalMs) || intervalMs < 200) {
    throw new Error(`interval must be an integer >= 200 ms, received ${String(intervalMs)}`);
  }
  const totalMeters = cumulative[cumulative.length - 1];
  const speedMps = (speedKmh * 1000) / 3600;
  const durationSeconds = totalMeters / speedMps;
  const steps = Math.max(0, Math.ceil((durationSeconds * 1000) / intervalMs));
  if (steps > 20000) {
    throw new Error(
      `route at ${String(speedKmh)} km/h would need ${String(steps)} points; raise the interval or speed`,
    );
  }
  const samples = [];
  for (let step = 0; step <= steps; step += 1) {
    const atSeconds = step === steps ? durationSeconds : (step * intervalMs) / 1000;
    const distanceMeters = Math.min(totalMeters, speedMps * atSeconds);
    const point = pointAtDistance(points, cumulative, distanceMeters);
    samples.push({
      atSeconds,
      distanceMeters,
      lat: point.lat,
      lng: point.lng,
    });
  }
  return { totalMeters, speedKmh, durationSeconds, intervalMs, samples };
}

export async function fetchOsrmRoute({
  fromLat,
  fromLng,
  toLat,
  toLng,
  osrmBase = DEFAULT_OSRM_BASE,
}) {
  const url =
    `${osrmBase.replace(/\/+$/, "")}/route/v1/driving/` +
    `${fromLng},${fromLat};${toLng},${toLat}?overview=full&geometries=geojson`;
  let response;
  try {
    response = await fetch(url, { signal: AbortSignal.timeout(15_000) });
  } catch (error) {
    throw new Error(
      `OSRM is not reachable at ${osrmBase} (${error instanceof Error ? error.message : String(error)}). ` +
        "Start the maps profile (docker compose --profile maps up -d osrm) and build the graph with pnpm maps:osrm if it is missing.",
    );
  }
  if (!response.ok) {
    throw new Error(`OSRM answered HTTP ${String(response.status)} for ${url}`);
  }
  const body = await response.json();
  if (body.code !== "Ok" || !Array.isArray(body.routes) || body.routes.length === 0) {
    throw new Error(
      `OSRM answered "${String(body.code)}" for the route from pickup to destination`,
    );
  }
  const route = body.routes[0];
  const coordinates = route?.geometry?.coordinates;
  if (!Array.isArray(coordinates) || coordinates.length < 2) {
    throw new Error("OSRM route returned no usable geometry");
  }
  return {
    coordinates,
    distanceMeters: Number(route.distance ?? 0),
    durationSeconds: Number(route.duration ?? 0),
  };
}

export function parseArgs(argv) {
  const args = {
    fromLat: null,
    fromLng: null,
    toLat: null,
    toLng: null,
    speedKmh: 30,
    intervalMs: 1000,
    osrmBase: process.env["OSRM_BASE_URL"] ?? DEFAULT_OSRM_BASE,
  };
  for (let index = 0; index < argv.length; index += 1) {
    const flag = argv[index];
    const next = () => {
      index += 1;
      const value = argv[index];
      if (value === undefined) throw new Error(`${String(flag)} needs a value`);
      return value;
    };
    switch (flag) {
      case "--from-lat":
        args.fromLat = Number(next());
        break;
      case "--from-lng":
        args.fromLng = Number(next());
        break;
      case "--to-lat":
        args.toLat = Number(next());
        break;
      case "--to-lng":
        args.toLng = Number(next());
        break;
      case "--speed":
        args.speedKmh = Number(next());
        break;
      case "--interval-ms":
        args.intervalMs = Number(next());
        break;
      case "--osrm-base":
        args.osrmBase = next();
        break;
      default:
        throw new Error(`Unknown argument '${String(flag)}'`);
    }
  }
  for (const key of ["fromLat", "fromLng", "toLat", "toLng"]) {
    if (!Number.isFinite(args[key]))
      throw new Error(
        `missing or invalid --${key.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)}`,
      );
  }
  return args;
}

const isMain =
  process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  try {
    const args = parseArgs(process.argv.slice(2));
    const route = await fetchOsrmRoute(args);
    const metrics = buildRouteMetrics(route.coordinates);
    const schedule = buildDriveSchedule(
      metrics.points,
      metrics.cumulative,
      args.speedKmh,
      args.intervalMs,
    );
    process.stdout.write(
      `${JSON.stringify({
        osrmDistanceMeters: route.distanceMeters,
        routeMeters: metrics.totalMeters,
        osrmDurationSeconds: route.durationSeconds,
        ...schedule,
      })}\n`,
    );
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  }
}
