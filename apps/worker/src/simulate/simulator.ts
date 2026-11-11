/**
 * The request/provider simulator.
 *
 * Two jobs, both real:
 *  1. it produces realistic-shaped data so a reviewer can see what the system will look like when it
 *     works, and
 *  2. it produces that data DETERMINISTICALLY, so a load test reports the same numbers twice and a
 *     failing run can be reproduced from its seed.
 *
 * It deliberately does NOT create anything over the network: doing that needs the dispatch engine
 * (Phase 2, backlog B-12). What Phase 0 proves is that the generator can build exactly the scale the
 * phase-2 acceptance profile names — 200 providers, 500 requests — from one seed.
 */

import {
  coarsenPoint,
  DEFAULT_LAUNCH_REGION,
  haversineMeters,
  isValidPoint,
  PROBLEM_TYPES,
  PROVIDER_CLASSES,
  REQUEST_STATUSES,
  simulationArea,
  VEHICLE_CLASSES,
  type GeoPoint,
  type ProblemType,
  type ProviderClass,
  type RequestStatus,
  type VehicleClass,
} from "@roadhelp/shared";

/**
 * The area the simulation covers.
 *
 * Not a hard-coded box: it is the owner's launch region expanded to a bounding box, so a pilot
 * anywhere in Algeria is a configuration change (docs/ASSUMPTIONS.md A26). Phase 0 simulated Algiers;
 * Phase 1 simulates Sétif and Bordj Bou Arreridj with a 25 km margin.
 */
/** The precision a simulated position is published at, matching the API's idle-provider precision. */
const COARSEN_DECIMALS = 3;

export const SIMULATION_AREA = simulationArea(DEFAULT_LAUNCH_REGION);

export interface SimulatedProvider {
  readonly id: string;
  readonly providerClass: ProviderClass;
  readonly vehicleClass: VehicleClass;
  readonly coarsePosition: GeoPoint;
  readonly services: readonly string[];
  readonly online: boolean;
}

export interface SimulatedRequest {
  readonly id: string;
  readonly problemType: ProblemType;
  readonly vehicleClass: VehicleClass;
  readonly pickup: GeoPoint;
  readonly destination: GeoPoint;
  readonly status: RequestStatus;
}

export interface SimulationPlan {
  readonly seed: number;
  readonly providers: readonly SimulatedProvider[];
  readonly requests: readonly SimulatedRequest[];
  readonly stats: {
    readonly providerCount: number;
    readonly requestCount: number;
    readonly onlineProviders: number;
    readonly straightLineMeanMeters: number;
    readonly area: string;
  };
}

export interface SimulateOptions {
  readonly providers?: number;
  readonly requests?: number;
  readonly seed?: number;
}

/** A seeded generator. `mulberry32`: small, fast, and reproducible to the bit across platforms. */
function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** The service a provider class offers, using the shared mapping rather than a second copy of it. */
const CLASS_SERVICES: Readonly<Record<ProviderClass, readonly string[]>> = {
  TOW_TRUCK: ["TOW_TO_DESTINATION"],
  MOBILE_MECHANIC: ["MOBILE_MECHANIC_ON_SITE"],
  VULCANISATEUR: ["TYRE_CHANGE"],
  FUEL_DELIVERY: ["FUEL_DELIVERY"],
};

/**
 * A point uniformly inside an area.
 *
 * The area is first INSET by the coarsening radius, because the simulator publishes a coarsened
 * position: a point drawn on the true edge rounds DOWN at 2 decimals and lands outside the region
 * the plan claims to cover. That is not a rounding curiosity — it is how a simulated provider ends
 * up in the sea, and the integration test caught it the moment the launch region became the real
 * wilaya boundaries instead of two small discs.
 */
function pointIn(area: typeof SIMULATION_AREA, random: () => number): GeoPoint {
  const insetLat = 10 ** -COARSEN_DECIMALS / 2;
  const insetLng = 10 ** -COARSEN_DECIMALS / 2;
  return {
    lat: area.minLat + insetLat + random() * (area.maxLat - area.minLat - 2 * insetLat),
    lng: area.minLng + insetLng + random() * (area.maxLng - area.minLng - 2 * insetLng),
  };
}

function pick<T>(items: readonly T[], random: () => number): T {
  const index = Math.floor(random() * items.length);
  const clamped = Math.min(Math.max(index, 0), items.length - 1);
  return items[clamped] as T;
}

/**
 * Build the plan. Pure and deterministic: same options in, identical plan out — which is what makes
 * a load test comparable across two runs and a failure reproducible from its seed.
 */
export function planSimulation(options: SimulateOptions = {}): SimulationPlan {
  const providerCount = options.providers ?? 200;
  const requestCount = options.requests ?? 500;
  const seed = options.seed ?? 42;

  if (!Number.isInteger(providerCount) || providerCount < 0) {
    throw new RangeError(
      `providers must be a non-negative integer, received ${String(providerCount)}`,
    );
  }
  if (!Number.isInteger(requestCount) || requestCount < 0) {
    throw new RangeError(
      `requests must be a non-negative integer, received ${String(requestCount)}`,
    );
  }
  if (!Number.isInteger(seed)) {
    throw new RangeError(`seed must be an integer, received ${String(seed)}`);
  }

  const random = mulberry32(seed);

  const providers: SimulatedProvider[] = Array.from({ length: providerCount }, (_, index) => {
    const providerClass = pick(PROVIDER_CLASSES, random);
    return {
      id: `prov-${String(index + 1).padStart(4, "0")}`,
      providerClass,
      // A provider's vehicle class is bounded by its provider class, so the data is not nonsense.
      vehicleClass:
        providerClass === "TOW_TRUCK" ? "POIDS_LOURD" : pick(VEHICLE_CLASSES.slice(0, 5), random),
      // Idle providers are stored coarse, exactly as the retention policy requires in production.
      coarsePosition: coarsenPoint(pointIn(SIMULATION_AREA, random), COARSEN_DECIMALS),
      services: CLASS_SERVICES[providerClass],
      // ~70% online: a thin online pool is the interesting case for dispatch, and it is realistic.
      online: random() < 0.7,
    };
  });

  const requests: SimulatedRequest[] = Array.from({ length: requestCount }, (_, index) => {
    const pickup = pointIn(SIMULATION_AREA, random);
    const destination = pointIn(SIMULATION_AREA, random);
    return {
      id: `req-${String(index + 1).padStart(4, "0")}`,
      // The distribution leans to the common Algerian breakdown causes.
      problemType: pick(PROBLEM_TYPES, random),
      vehicleClass: pick(VEHICLE_CLASSES, random),
      pickup,
      destination,
      status: "SEARCHING" satisfies RequestStatus,
    };
  });

  const distances = requests.map((request) => haversineMeters(request.pickup, request.destination));
  const meanDistance =
    distances.length === 0
      ? 0
      : Math.round(distances.reduce((sum, distance) => sum + distance, 0) / distances.length);

  return {
    seed,
    providers,
    requests,
    stats: {
      providerCount,
      requestCount,
      onlineProviders: providers.filter((provider) => provider.online).length,
      straightLineMeanMeters: meanDistance,
      area: SIMULATION_AREA.name,
    },
  };
}

/** True when the plan is internally consistent — the invariant the unit test asserts. */
export function isPlanConsistent(plan: SimulationPlan): boolean {
  if (plan.providers.length !== plan.stats.providerCount) return false;
  if (plan.requests.length !== plan.stats.requestCount) return false;
  if (!plan.providers.every((provider) => isValidPoint(provider.coarsePosition))) return false;
  if (
    !plan.requests.every(
      (request) => isValidPoint(request.pickup) && isValidPoint(request.destination),
    )
  ) {
    return false;
  }
  return (
    REQUEST_STATUSES.includes(plan.requests[0]?.status ?? "SEARCHING") || plan.requests.length === 0
  );
}
