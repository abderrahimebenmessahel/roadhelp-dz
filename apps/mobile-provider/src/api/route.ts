/**
 * Turning route JSON into something the UI can trust.
 *
 * The API client's types describe what a CURRENT server returns. The phone can be talking to an older
 * container (that was the real state on 2026-12-13: the new endpoints answered 404), a proxy can
 * truncate a body, and a test can hand over a response with fields missing. Types do not survive the
 * wire, so route responses are validated here before geometry reaches MapLibre or the guidance math.
 *
 * A missing or malformed route is `null`, never a partial object with `undefined` coordinates. The
 * screens already know what to do with `null` (show "route unavailable", keep Accept/Decline), so this
 * is the only place that has to know the shape.
 */

import type {
  GeoPoint,
  OfferRoute,
  PriceSnapshot,
  RouteGeometry,
  RouteStep,
} from "@roadhelp/api-client";
import { isCoordinate, isPoint, type Coordinate } from "./geo";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function finiteNonNegative(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null;
}

function parseStep(value: unknown): RouteStep | null {
  if (!isRecord(value)) return null;
  const distance = finiteNonNegative(value["distanceMeters"]);
  const duration = finiteNonNegative(value["durationSeconds"]);
  const name = typeof value["name"] === "string" ? value["name"] : "";
  const maneuver = value["maneuver"];
  if (distance === null || duration === null || !isRecord(maneuver)) return null;
  const location = maneuver["location"];
  if (!isPoint(location)) return null;
  return {
    distanceMeters: distance,
    durationSeconds: duration,
    name,
    maneuver: {
      type: typeof maneuver["type"] === "string" ? maneuver["type"] : "turn",
      modifier: typeof maneuver["modifier"] === "string" ? maneuver["modifier"] : null,
      location,
    },
  };
}

/**
 * A drawable route: finite summary, at least two valid coordinates, and only valid steps.
 *
 * Empty/one-point geometry is `null`: MapLibre cannot draw it, `projectOnPolyline` has nothing to
 * project onto, and a "route" the driver cannot follow must not enable off-route logic.
 */
export function parseJourneyRoute(value: unknown): RouteGeometry | null {
  if (!isRecord(value)) return null;
  const distanceMeters = finiteNonNegative(value["distanceMeters"]);
  const durationSeconds = finiteNonNegative(value["durationSeconds"]);
  if (distanceMeters === null || durationSeconds === null) return null;

  const rawGeometry = value["geometry"];
  if (!Array.isArray(rawGeometry)) return null;
  const geometry: Coordinate[] = [];
  for (const pair of rawGeometry) {
    if (!isCoordinate(pair)) return null;
    geometry.push([pair[0], pair[1]]);
  }
  if (geometry.length < 2) return null;

  const rawSteps = value["steps"];
  const steps: RouteStep[] = [];
  if (Array.isArray(rawSteps)) {
    for (const raw of rawSteps) {
      const step = parseStep(raw);
      if (step !== null) steps.push(step);
    }
  }

  return { distanceMeters, durationSeconds, geometry, steps };
}

export interface OfferRouteFallback {
  readonly offerId: string;
  /** Null when even the offer did not carry a valid pickup; then the preview cannot be drawn. */
  readonly pickup: GeoPoint | null;
  readonly destination: GeoPoint | null;
  readonly price: PriceSnapshot;
  readonly expiresAt: string;
}

/**
 * The offer preview, or null when the response is unusable.
 *
 * The fallback values come from the offer itself. The server's route response is preferred, but an
 * older API that omits `pickup`/`destination` in the route body must still draw the legs it did send.
 */
export function parseOfferRoute(value: unknown, fallback: OfferRouteFallback): OfferRoute | null {
  if (!isRecord(value)) return null;
  const pickup = isPoint(value["pickup"]) ? value["pickup"] : fallback.pickup;
  if (pickup === null) return null;
  const rawDestination = value["destination"];
  const destination = isPoint(rawDestination)
    ? rawDestination
    : rawDestination === null
      ? null
      : fallback.destination;

  const legs = value["legs"];
  const toPickup = isRecord(legs) ? parseJourneyRoute(legs["toPickup"]) : null;
  const toDestination = isRecord(legs) ? parseJourneyRoute(legs["toDestination"]) : null;

  return {
    offerId: typeof value["offerId"] === "string" ? value["offerId"] : fallback.offerId,
    coarsened: value["coarsened"] === true,
    pickup,
    destination,
    legs: { toPickup, toDestination },
    price: fallback.price,
    expiresAt: typeof value["expiresAt"] === "string" ? value["expiresAt"] : fallback.expiresAt,
  };
}
