/**
 * The tariff engine — the only place a price is computed (ADR-0010).
 *
 * Pure, deterministic, integer arithmetic. The client never sends a price; this module runs
 * server-side only. A computed price is frozen into an immutable snapshot at confirmation and never
 * changes afterwards.
 *
 * Rounding: each step rounds half-up to the nearest minor unit, so the same inputs always produce
 * the same output on every platform. No floating-point money anywhere.
 */

import {
  applyBasisPoints,
  money,
  VEHICLE_CLASSES,
  type Money,
  type VehicleClass,
} from "./types.js";
import { OutOfRangeError } from "./errors.js";

/** Basis points; `10000` = ×1.0. */
export type BasisPoints = number;

export interface NightWindow {
  /** Inclusive start hour in local Algerian time (0-23). */
  readonly startHour: number;
  /** Exclusive end hour in local Algerian time (1-24). A window may cross midnight. */
  readonly endHour: number;
}

export interface Tariff {
  readonly id: string;
  readonly name: string;
  /** Monotonic version used in the price snapshot, so a dispute can be replayed. */
  readonly version: number;
  readonly currency: "DZD";
  readonly baseFareMinor: number;
  readonly perKmFareMinor: number;
  /** Floor: a very short job still costs at least this. */
  readonly minFareMinor: number;
  /** Ceiling: THE HARD CAP. Never exceeded, no matter the inputs. */
  readonly maxFareMinor: number;
  readonly cancelFeeMinor: number;
  /** Free cancellation window after confirmation. */
  readonly graceWindowSeconds: number;
  readonly nightSurchargeBp: BasisPoints;
  readonly remoteSurchargeBp: BasisPoints;
  readonly nightWindow: NightWindow;
  /** Distance beyond which the remote surcharge applies. */
  readonly remoteThresholdKm: number;
  readonly vehicleClassMultipliersBp: Readonly<Record<VehicleClass, BasisPoints>>;
}

export interface PriceInput {
  /** Routing distance in metres (OSRM). Straight-line distance is only used as a degraded fallback. */
  readonly distanceMeters: number;
  readonly vehicleClass: VehicleClass;
  /** Instant at which the price is computed, unix seconds (rules out dynamic pricing by design). */
  readonly atUnixSeconds: number;
  /** Local hour in Algeria, or the whole window when null. Computed from `atUnixSeconds` by the caller. */
  readonly localHour: number | null;
}

export interface Surcharge {
  readonly code: "NIGHT" | "REMOTE";
  readonly basisMinor: number;
  readonly rateBp: BasisPoints;
  readonly amountMinor: number;
  readonly labelKey: string;
}

export interface PriceResult {
  readonly tariffId: string;
  readonly tariffVersion: number;
  readonly currency: "DZD";
  readonly distanceMeters: number;
  readonly distanceKm: number;
  readonly billableKm: number;
  readonly baseFareMinor: number;
  readonly distanceFareMinor: number;
  readonly vehicleMultiplierBp: BasisPoints;
  readonly subtotalMinor: number;
  readonly surcharges: readonly Surcharge[];
  readonly minFareApplied: boolean;
  readonly capApplied: boolean;
  readonly total: Money;
  readonly breakdownLineIds: readonly string[];
}

/** Billable kilometres: any part of a kilometre counts as a whole kilometre. Transparent to the customer. */
export function billableKm(distanceMeters: number): number {
  if (!Number.isFinite(distanceMeters) || distanceMeters < 0) {
    throw new OutOfRangeError(
      `distanceMeters must be a non-negative finite number, received ${String(distanceMeters)}`,
    );
  }
  return Math.ceil(distanceMeters / 1000);
}

/** True when `localHour` falls inside the night window (a window may cross midnight). */
export function isNight(localHour: number, window: NightWindow): boolean {
  if (!Number.isInteger(localHour) || localHour < 0 || localHour > 23) {
    throw new OutOfRangeError(`localHour must be an integer 0-23, received ${String(localHour)}`);
  }
  if (window.startHour === window.endHour) return false;
  if (window.startHour < window.endHour) {
    return localHour >= window.startHour && localHour < window.endHour;
  }
  // Crosses midnight, e.g. 22 -> 6.
  return localHour >= window.startHour || localHour < window.endHour;
}

export function validateTariff(tariff: Tariff): void {
  const required: ReadonlyArray<[string, boolean]> = [
    [
      "the hard cap (maxFareMinor) must be >= minFareMinor",
      tariff.maxFareMinor >= tariff.minFareMinor,
    ],
    ["baseFareMinor must be >= 0", tariff.baseFareMinor >= 0],
    ["perKmFareMinor must be >= 0", tariff.perKmFareMinor >= 0],
    ["cancelFeeMinor must be >= 0", tariff.cancelFeeMinor >= 0],
    ["maxFareMinor must be >= 0", tariff.maxFareMinor >= 0],
    ["remoteThresholdKm must be >= 0", tariff.remoteThresholdKm >= 0],
    ["graceWindowSeconds must be >= 0", tariff.graceWindowSeconds >= 0],
  ];
  for (const [message, ok] of required) {
    if (!ok) throw new OutOfRangeError(message);
  }
  // Every vehicle class must have an explicit, positive multiplier; a missing one makes the job free.
  for (const vehicleClass of VEHICLE_CLASSES) {
    if (!Object.hasOwn(tariff.vehicleClassMultipliersBp, vehicleClass)) {
      throw new OutOfRangeError(`vehicleClassMultipliersBp is missing the "${vehicleClass}" class`);
    }
    if (tariff.vehicleClassMultipliersBp[vehicleClass] <= 0) {
      throw new OutOfRangeError(`vehicleClassMultipliersBp["${vehicleClass}"] must be > 0`);
    }
  }
}

/**
 * The multiplier for one vehicle class. `validateTariff` runs first and guarantees it exists, so the
 * throw here is a backstop against a tariff that skipped validation.
 */
export function multiplierFor(tariff: Tariff, vehicleClass: VehicleClass): BasisPoints {
  const multiplier = tariff.vehicleClassMultipliersBp[vehicleClass];
  if (typeof multiplier !== "number" || !(multiplier > 0)) {
    throw new OutOfRangeError(
      `vehicleClassMultipliersBp["${vehicleClass}"] must be a positive number; the tariff was not validated`,
    );
  }
  return multiplier;
}

/**
 * Compute the price. This is the ONLY price function in the system.
 *
 * Order of operations (fixed and documented so it can be disputed and replayed):
 *   1. base = baseFare
 *   2. distance = perKm × billableKm
 *   3. subtotal = round((base + distance) × vehicleMultiplier)
 *   4. surcharges are computed on the subtotal
 *   5. total = subtotal + surcharges
 *   6. minimum fare floor
 *   7. HARD CAP
 */
export function computePrice(tariff: Tariff, input: PriceInput): PriceResult {
  validateTariff(tariff);

  const km = billableKm(input.distanceMeters);
  const distanceFare = tariff.perKmFareMinor * km;
  const multiplierBp = multiplierFor(tariff, input.vehicleClass);
  const withMultiplier = applyBasisPoints(tariff.baseFareMinor + distanceFare, multiplierBp);

  const surcharges: Surcharge[] = [];
  if (input.localHour !== null && isNight(input.localHour, tariff.nightWindow)) {
    surcharges.push({
      code: "NIGHT",
      basisMinor: withMultiplier,
      rateBp: tariff.nightSurchargeBp,
      amountMinor: applyBasisPoints(withMultiplier, tariff.nightSurchargeBp),
      labelKey: "surcharge.night",
    });
  }
  if (km > tariff.remoteThresholdKm) {
    surcharges.push({
      code: "REMOTE",
      basisMinor: withMultiplier,
      rateBp: tariff.remoteSurchargeBp,
      amountMinor: applyBasisPoints(withMultiplier, tariff.remoteSurchargeBp),
      labelKey: "surcharge.remote",
    });
  }

  const surchargeTotalMinor = surcharges.reduce((sum, s) => sum + s.amountMinor, 0);
  let total = withMultiplier + surchargeTotalMinor;

  const minFareApplied = total < tariff.minFareMinor;
  if (minFareApplied) total = tariff.minFareMinor;

  let capApplied = false;
  if (total > tariff.maxFareMinor) {
    total = tariff.maxFareMinor;
    capApplied = true;
  }

  return {
    tariffId: tariff.id,
    tariffVersion: tariff.version,
    currency: tariff.currency,
    distanceMeters: input.distanceMeters,
    distanceKm: Math.round((input.distanceMeters / 1000) * 100) / 100,
    billableKm: km,
    baseFareMinor: tariff.baseFareMinor,
    distanceFareMinor: distanceFare,
    vehicleMultiplierBp: multiplierBp,
    subtotalMinor: withMultiplier,
    surcharges,
    minFareApplied,
    capApplied,
    total: money(total, tariff.currency),
    breakdownLineIds: [
      "fare.base",
      "fare.distance",
      "fare.vehicle_class",
      ...surcharges.map((s) => s.labelKey),
      ...(minFareApplied ? ["fare.minimum_applied"] : []),
      ...(capApplied ? ["fare.cap_applied"] : []),
    ],
  };
}

export type CancellationPolicy =
  | "free_before_confirm"
  | "free_within_grace_window"
  | "fee_applies"
  | "not_cancellable";

export interface CancellationDecision {
  readonly policy: CancellationPolicy;
  readonly fee: Money;
  readonly labelKey: string;
}

/**
 * Cancellation fee rules. The fee is shown to the customer BEFORE the request is sent
 * (docs/API-DESIGN.md §3) — it is never a surprise.
 *
 * @param status the request's current status
 * @param secondsSinceConfirmation null when the request never reached confirmation
 */
export function cancellationFee(
  tariff: Tariff,
  status: string,
  secondsSinceConfirmation: number | null,
): CancellationDecision {
  const zero = money(0, tariff.currency);

  if (status === "AWAITING_CONFIRMATION" || status === "PENDING_PRICING" || status === "DRAFT") {
    return { policy: "free_before_confirm", fee: zero, labelKey: "cancel.free_before_confirm" };
  }
  if (
    status === "CANCELLED" ||
    status === "DONE" ||
    status === "RESOLVED" ||
    status === "DISPUTED"
  ) {
    return { policy: "not_cancellable", fee: zero, labelKey: "cancel.not_cancellable" };
  }
  if (secondsSinceConfirmation === null) {
    // Searching without a recorded confirmation timestamp should be impossible; fail loudly rather
    // than charging the customer.
    throw new OutOfRangeError(
      "A request in a cancellable searching status must carry its confirmation timestamp",
    );
  }
  if (secondsSinceConfirmation <= tariff.graceWindowSeconds) {
    return {
      policy: "free_within_grace_window",
      fee: zero,
      labelKey: "cancel.free_within_grace_window",
    };
  }
  return {
    policy: "fee_applies",
    fee: money(tariff.cancelFeeMinor, tariff.currency),
    labelKey: "cancel.fee_applies",
  };
}

/** True when the price was limited by the hard cap. Surfaced as a metric, never silently. */
export function hitHardCap(result: PriceResult): boolean {
  return result.capApplied;
}
