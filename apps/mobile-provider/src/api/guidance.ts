/**
 * What the navigation banner should say, and when the driver has left the route or arrived.
 *
 * These are the decisions a driver acts on, so they live outside the screen and are tested in node:
 *
 *  - the NEXT manoeuvre is the first step whose location is still ahead along the route geometry,
 *    not merely the nearest point — a roundabout behind the car must not be announced;
 *  - OFF-ROUTE means the position is more than 50 m from the polyline;
 *  - ARRIVAL means inside the radius continuously for a dwell time, not one GPS jump.
 *
 * The text is built from a translator, so the Arabic wording comes from the catalog (glossary), not
 * from this module.
 */

import type { RouteGeometry, RouteStep } from "@roadhelp/api-client";
import {
  distanceMeters,
  distanceToPolyline,
  isCoordinate,
  isPoint,
  polylineLength,
  projectOnPolyline,
  type Point,
  type PointLike,
} from "./geo";

/** Off-route threshold from the objective: 50 m. */
export const OFF_ROUTE_METERS = 50;
/** How long the driver must stay off-route before the app re-routes. */
export const OFF_ROUTE_DWELL_MS = 5_000;
/** Auto-arrival: 75 m, held for 10 s. */
export const ARRIVAL_RADIUS_METERS = 75;
export const ARRIVAL_DWELL_MS = 10_000;
/** Finish prompt: 100 m from the destination. */
export const FINISH_RADIUS_METERS = 100;

export interface ManeuverAhead {
  readonly step: RouteStep;
  readonly distanceMeters: number;
  /**
   * A stable key for the banner and for voice: step index + manoeuvre location. A step whose key is
   * unchanged must not be spoken again on every GPS tick.
   */
  readonly key: string;
}

function toPoint(coordinate: readonly [number, number]): Point {
  return { lat: coordinate[1], lng: coordinate[0] };
}

/** A route is usable only when its geometry and numeric summary are valid. */
function isUsableRoute(route: RouteGeometry | null | undefined): route is RouteGeometry {
  return (
    route !== null &&
    route !== undefined &&
    Number.isFinite(route.distanceMeters) &&
    Number.isFinite(route.durationSeconds) &&
    Array.isArray(route.geometry) &&
    route.geometry.length >= 2 &&
    route.geometry.every(isCoordinate) &&
    Array.isArray(route.steps)
  );
}

/** Cumulative distance to each vertex, aligned with `line`. */
function cumulative(line: readonly (readonly [number, number])[]): readonly number[] {
  const result: number[] = [0];
  for (let index = 1; index < line.length; index += 1) {
    const start = line[index - 1];
    const end = line[index];
    const previous = result[index - 1] ?? 0;
    result.push(
      start === undefined || end === undefined
        ? previous
        : previous + distanceMeters(toPoint(start), toPoint(end)),
    );
  }
  return result;
}

/** Index of the geometry vertex nearest to a location. */
function nearestVertexIndex(location: Point, line: readonly (readonly [number, number])[]): number {
  let nearest = 0;
  let best = Number.POSITIVE_INFINITY;
  for (let index = 0; index < line.length; index += 1) {
    const coordinate = line[index];
    if (coordinate === undefined) continue;
    const distance = distanceMeters(location, toPoint(coordinate));
    if (distance < best) {
      best = distance;
      nearest = index;
    }
  }
  return nearest;
}

/**
 * The step the driver is heading into, and how far the manoeuvre is.
 *
 * A step whose location is behind the projected position is skipped. When every step is behind (the
 * last few metres to the destination), the final step is returned with the remaining route distance.
 */
export function nextManeuver(
  route: RouteGeometry | null | undefined,
  position: PointLike,
): ManeuverAhead | null {
  if (!isUsableRoute(route) || !isPoint(position) || route.steps.length === 0) return null;
  const projection = projectOnPolyline(position, route.geometry);
  const distances = cumulative(route.geometry);

  // The type says every step is complete; the wire does not guarantee it. Read defensively.
  const steps = route.steps as readonly (RouteStep | null | undefined)[];
  for (const [index, step] of steps.entries()) {
    if (step === null || step === undefined) continue;
    const maneuver = (step as { readonly maneuver?: { readonly location?: unknown } }).maneuver;
    if (!isPoint(maneuver?.location)) continue;
    const vertex = nearestVertexIndex(maneuver.location, route.geometry);
    // A vertex at or before the projection is behind the car (one vertex of tolerance covers the
    // segment the car is on).
    if (vertex <= projection.segmentIndex) continue;
    const along = distances[vertex] ?? projection.alongMeters;
    return {
      step,
      distanceMeters: Math.max(0, along - projection.alongMeters),
      key: `${String(index)}:${step.maneuver.type}:${step.maneuver.location.lat.toFixed(5)},${step.maneuver.location.lng.toFixed(5)}`,
    };
  }

  const last = route.steps[route.steps.length - 1];
  if (last === undefined) return null;
  return {
    step: last,
    distanceMeters: Math.max(0, polylineLength(route.geometry) - projection.alongMeters),
    key: `last:${last.maneuver.type}`,
  };
}

/** True when the position is more than `threshold` metres from the route. */
export function isOffRoute(
  route: RouteGeometry | null | undefined,
  position: PointLike,
  threshold = OFF_ROUTE_METERS,
): boolean {
  // Unknown geometry is not evidence of being off route: a false here disables re-routing instead of
  // sending the driver a bogus route while the real one is still loading.
  if (!isUsableRoute(route) || !isPoint(position) || !Number.isFinite(threshold)) return false;
  return distanceToPolyline(position, route.geometry) > threshold;
}

export interface DwellState {
  /** When the condition first became true, or null while it is false. */
  readonly since: number | null;
}

/** Advance a "continuously true for `dwellMs`" detector by one observation. */
export function dwell(
  state: DwellState,
  condition: boolean,
  now: number,
  dwellMs: number,
): { readonly state: DwellState; readonly reached: boolean } {
  if (!condition) return { state: { since: null }, reached: false };
  const since = state.since ?? now;
  return { state: { since }, reached: now - since >= dwellMs };
}

/** The semantic direction of a manoeuvre, for the banner icon and the spoken sentence. */
export type ManeuverDirection =
  | "left"
  | "right"
  | "straight"
  | "roundabout"
  | "u-turn"
  | "arrive"
  | "merge";

export function maneuverDirection(step: RouteStep | null | undefined): ManeuverDirection {
  if (step === null || step === undefined) return "straight";
  const maneuver = (
    step as { readonly maneuver?: { readonly type?: unknown; readonly modifier?: unknown } }
  ).maneuver;
  const type = typeof maneuver?.type === "string" ? maneuver.type : "";
  if (type === "arrive") return "arrive";
  if (type === "roundabout" || type === "rotary") {
    return "roundabout";
  }
  if (type === "merge") return "merge";
  const modifier = typeof maneuver?.modifier === "string" ? maneuver.modifier : "";
  if (modifier.includes("uturn") || modifier === "sharp left" || modifier === "sharp right") {
    return modifier === "sharp left" ? "left" : modifier === "sharp right" ? "right" : "u-turn";
  }
  if (modifier.includes("left")) return "left";
  if (modifier.includes("right")) return "right";
  return "straight";
}

/** A calling convention for the catalog, so this module has no i18n dependency. */
export type Translate = (key: string, values?: Readonly<Record<string, string>>) => string;

/**
 * The sentence the phone speaks for one manoeuvre.
 *
 * The street name comes from OSM and may be empty; the sentence then omits it rather than saying
 * "onto an unnamed road" every time. Distance is formatted by the caller (locale rules live in
 * `format.ts`).
 */
export function maneuverSentence(
  step: RouteStep | null | undefined,
  distanceLabel: string,
  t: Translate,
): string {
  const street = (step?.name ?? "").trim();
  const direction = maneuverDirection(step);
  switch (direction) {
    case "arrive":
      return t("guidance.arrive");
    case "roundabout":
      return street.length === 0
        ? t("guidance.roundabout", { distance: distanceLabel })
        : t("guidance.roundaboutStreet", { distance: distanceLabel, street });
    case "left":
      return street.length === 0
        ? t("guidance.left", { distance: distanceLabel })
        : t("guidance.leftStreet", { distance: distanceLabel, street });
    case "right":
      return street.length === 0
        ? t("guidance.right", { distance: distanceLabel })
        : t("guidance.rightStreet", { distance: distanceLabel, street });
    case "u-turn":
      return t("guidance.uTurn", { distance: distanceLabel });
    case "merge":
      return street.length === 0
        ? t("guidance.merge", { distance: distanceLabel })
        : t("guidance.mergeStreet", { distance: distanceLabel, street });
    case "straight":
      return street.length === 0
        ? t("guidance.straight", { distance: distanceLabel })
        : t("guidance.straightStreet", { distance: distanceLabel, street });
  }
}
