/**
 * The proposal pricing model (ADR-0017).
 *
 * The reference price is still the tariff engine's output (ADR-0010, unchanged). What changes is
 * what a provider may ask for it: a whole-dinar price inside an administrator-configured band around
 * that reference, clamped by the tariff's own floor and HARD CAP. The customer selects one proposal;
 * the selection becomes the agreed price and never moves again.
 *
 * This module is pure. SQL and row locks live in the services; the ordering and rounding rules that
 * two implementations would otherwise disagree about live here, once.
 */

import { OutOfRangeError } from "./errors.js";
import type { ProblemType, ServiceType, VehicleClass } from "./types.js";
import { PROBLEM_TO_SERVICE } from "./types.js";

/** Default band, as basis points of the reference. 8000 = 80%, 15000 = 150%. */
export const DEFAULT_PROPOSAL_MIN_BP = 8000;
export const DEFAULT_PROPOSAL_MAX_BP = 15000;

/** The smallest number of explicit proposals, and providers, that may be published as a market. */
export const MIN_MARKET_PROPOSALS = 5;
export const MIN_MARKET_PROVIDERS = 3;

/** The rolling window of the market statistic. */
export const MARKET_WINDOW_DAYS = 30;

/** The Redis key the worker publishes and the API reads. One snapshot, both sides agree. */
export const MARKET_STATS_CACHE_KEY = "market:stats:v1";

export type ProposalPriceSource = "REFERENCE" | "PROPOSAL";

/** One configured band, as stored by an administrator. */
export interface ProposalRangeConfig {
  readonly serviceType: ServiceType;
  readonly vehicleClass: VehicleClass;
  readonly minBp: number;
  readonly maxBp: number;
}

/**
 * The bounds an offer was made under, snapshotted on the offer.
 *
 * `minDzd`/`maxDzd` are the whole-dinar limits a provider's input must fall inside. When no whole
 * dinar exists inside the band (a very short trip whose floor is above its ceiling after rounding),
 * `maxDzd < minDzd` and only ACCEPT_REFERENCE is possible.
 */
export interface ProposalBounds {
  readonly referenceMinor: number;
  readonly minMinor: number;
  readonly maxMinor: number;
  readonly minDzd: number;
  readonly maxDzd: number;
}

/**
 * The pricing service for a problem: the first service the problem maps to.
 *
 * A problem can be served by more than one capability (a flat tyre by a vulcanisateur OR a tow
 * truck). The customer-facing service is the first mapping, and it is the one whose configured band
 * applies; every provider offered the request sees the same band, whichever capability they hold.
 */
export function pricingServiceFor(problemType: ProblemType): ServiceType {
  const services = PROBLEM_TO_SERVICE[problemType] as readonly ServiceType[] | undefined;
  const first = services?.[0];
  if (first === undefined) {
    // The mapping is exhaustive; an empty one is a code defect, not a data state.
    throw new OutOfRangeError(`problem type "${problemType}" has no pricing service`);
  }
  return first;
}

/** Whole-dinar ceiling/floor helpers, on integer minor units. */
function ceilDiv(value: number, divisor: number): number {
  return Math.ceil(value / divisor);
}

/**
 * Clamp a configured band to the tariff's floor and hard cap, and to whole dinars.
 *
 * The percentages are never allowed to escape the tariff: the effective minimum is at least the
 * minimum fare, and the effective maximum at most the hard cap. When the reference is itself at the
 * cap, the band collapses onto it rather than pretending a higher proposal is possible.
 */
export function proposalBounds(
  referenceMinor: number,
  minBp: number,
  maxBp: number,
  tariffMinMinor: number,
  tariffMaxMinor: number,
): ProposalBounds {
  if (!Number.isInteger(referenceMinor) || referenceMinor <= 0) {
    throw new OutOfRangeError(
      `referenceMinor must be a positive integer, received ${String(referenceMinor)}`,
    );
  }
  if (!Number.isInteger(minBp) || !Number.isInteger(maxBp) || minBp <= 0 || maxBp < minBp) {
    throw new OutOfRangeError(
      `proposal band must satisfy 0 < minBp <= maxBp, received ${String(minBp)}..${String(maxBp)}`,
    );
  }
  if (!Number.isInteger(tariffMinMinor) || !Number.isInteger(tariffMaxMinor)) {
    throw new OutOfRangeError("tariff floor and cap must be integer minor units");
  }

  const rawMin = Math.ceil((referenceMinor * minBp) / 10_000);
  const rawMax = Math.floor((referenceMinor * maxBp) / 10_000);
  const minMinor = Math.max(rawMin, tariffMinMinor);
  // A reference cannot exceed the tariff cap (the engine already enforced it), but a misconfigured
  // tariff or an old snapshot must not let a proposal escape the cap through arithmetic.
  const maxMinor = Math.min(Math.max(rawMax, minMinor), tariffMaxMinor);

  return {
    referenceMinor,
    minMinor,
    maxMinor,
    minDzd: ceilDiv(minMinor, 100),
    maxDzd: Math.floor(maxMinor / 100),
  };
}

/** True when the band contains at least one whole-dinar price. */
export function hasWholeDinarProposal(bounds: ProposalBounds): boolean {
  return bounds.maxDzd >= bounds.minDzd;
}

/**
 * Validate a provider's whole-dinar proposal and return it in minor units.
 *
 * Throws with the accepted range in the message and the details, so the provider app can render a
 * specific error instead of "invalid input".
 */
export function proposalPriceMinor(priceDzd: number, bounds: ProposalBounds): number {
  if (!Number.isInteger(priceDzd) || priceDzd <= 0) {
    throw new OutOfRangeError(
      `a proposal must be a positive whole number of dinars, received ${String(priceDzd)}`,
      { minDzd: bounds.minDzd, maxDzd: bounds.maxDzd },
    );
  }
  if (!hasWholeDinarProposal(bounds) || priceDzd < bounds.minDzd || priceDzd > bounds.maxDzd) {
    throw new OutOfRangeError(
      `a proposal must be between ${String(bounds.minDzd)} and ${String(bounds.maxDzd)} DZD`,
      { minDzd: bounds.minDzd, maxDzd: bounds.maxDzd, priceDzd },
    );
  }
  return priceDzd * 100;
}

/** The distance bands the market statistic publishes. */
export const DISTANCE_BANDS = ["0-5", "5-10", "10-20", "20-40", "40+"] as const;
export type DistanceBand = (typeof DISTANCE_BANDS)[number];

/** Which band a customer's trip belongs to. `0` (no destination) is the first band. */
export function distanceBand(distanceMeters: number): DistanceBand {
  if (!Number.isFinite(distanceMeters) || distanceMeters < 0) {
    throw new OutOfRangeError(
      `distanceMeters must be a non-negative finite number, received ${String(distanceMeters)}`,
    );
  }
  const km = distanceMeters / 1000;
  if (km < 5) return "0-5";
  if (km < 10) return "5-10";
  if (km < 20) return "10-20";
  if (km < 40) return "20-40";
  return "40+";
}

/** A proposal as the ordering rules see it. The server adds display fields around this shape. */
export interface OrderableProposal {
  readonly proposalId: string;
  readonly priceMinor: number;
  readonly etaSeconds: number;
  readonly createdAt: string;
}

/** Locale-independent comparison for ids and ISO timestamps (ASCII), with no hand-written branches. */
const collator = new Intl.Collator("en");
const compareText = (a: string, b: string): number => collator.compare(a, b);

/**
 * The order a customer sees proposals in: cheapest total first, then soonest arrival, then the
 * earlier proposal, then the proposal id. Deterministic, and independent of database row order.
 */
export function orderProposalsForDisplay<T extends OrderableProposal>(
  proposals: readonly T[],
): readonly T[] {
  return [...proposals].sort(
    (a, b) =>
      a.priceMinor - b.priceMinor ||
      a.etaSeconds - b.etaSeconds ||
      compareText(a.createdAt, b.createdAt) ||
      compareText(a.proposalId, b.proposalId),
  );
}

/**
 * The automatic selection under a customer's maximum budget.
 *
 * "Best" is the soonest arrival at or below the budget. Ties fall to the lower total, then the
 * earlier proposal, then the proposal id — the same deterministic tail as the display order, so a
 * retry on two identical offers cannot pick differently.
 */
export function bestProposalWithinBudget<T extends OrderableProposal>(
  proposals: readonly T[],
  maxBudgetMinor: number,
): T | null {
  if (!Number.isInteger(maxBudgetMinor) || maxBudgetMinor <= 0) {
    throw new OutOfRangeError(
      `maxBudgetMinor must be a positive integer, received ${String(maxBudgetMinor)}`,
    );
  }
  const eligible = proposals.filter((proposal) => proposal.priceMinor <= maxBudgetMinor);
  if (eligible.length === 0) return null;
  return [...eligible].sort(
    (a, b) =>
      a.etaSeconds - b.etaSeconds ||
      a.priceMinor - b.priceMinor ||
      compareText(a.createdAt, b.createdAt) ||
      compareText(a.proposalId, b.proposalId),
  )[0] as T;
}

/** Whether a set of proposals may be published as a market statistic. */
export function publishableMarket(proposalCount: number, providerCount: number): boolean {
  return proposalCount >= MIN_MARKET_PROPOSALS && providerCount >= MIN_MARKET_PROVIDERS;
}

/**
 * One published market cell. Counts are always present (admins see them); the money fields are null
 * when the cell is suppressed, so a client cannot accidentally render a price the rule forbids.
 */
export interface MarketStatCell {
  readonly vehicleClass: VehicleClass;
  readonly distanceBand: DistanceBand;
  readonly region: string;
  /** `proposed` = every explicit driver proposal; `selected` = the ones customers chose. */
  readonly series: "proposed" | "selected";
  readonly proposalCount: number;
  readonly providerCount: number;
  readonly published: boolean;
  readonly meanTotalMinor: number | null;
  readonly medianTotalMinor: number | null;
  readonly meanPerKmMinor: number | null;
  readonly medianPerKmMinor: number | null;
}

/** The whole cached snapshot the worker computes. */
export interface MarketStatsSnapshot {
  readonly generatedAt: string;
  readonly windowDays: number;
  readonly cells: readonly MarketStatCell[];
}
