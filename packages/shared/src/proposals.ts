/**
 * The proposal pricing model (ADR-0018, superseding the range part of ADR-0017).
 *
 * The reference price is still the tariff engine's output (ADR-0010, unchanged). A provider may now
 * propose ANY positive whole-dinar price, bounded only by a very high technical ceiling. The old
 * percentage band remains as an optional, OFF-by-default administrative configuration so that a
 * later legal answer can be applied without a code change; the tariff floor and hard cap constrain
 * the REFERENCE only, never what a driver may ask.
 *
 * The customer selects one proposal; the selection becomes the agreed price and never moves again.
 * Protections that do not limit the driver live here too: the high-price warning threshold and the
 * provider's unusual-price confirmation threshold.
 *
 * This module is pure. SQL and row locks live in the services; the ordering and rounding rules that
 * two implementations would otherwise disagree about live here, once.
 */

import { OutOfRangeError } from "./errors.js";
import type { ProblemType, ServiceType, VehicleClass } from "./types.js";
import { PROBLEM_TO_SERVICE } from "./types.js";

/** Optional band defaults, used only when an administrator explicitly enables a band. */
export const DEFAULT_PROPOSAL_MIN_BP = 8000;
export const DEFAULT_PROPOSAL_MAX_BP = 15000;
/** The proposal range is OFF by default (ADR-0018). */
export const DEFAULT_PROPOSAL_RANGE_ENABLED = false;

/**
 * Technical sanity ceiling for a single proposal, in whole dinars.
 *
 * 10,000,000 DZD is three orders of magnitude above a normal tow; it exists to stop an obvious
 * malformed entry (or a forged request), not to constrain a driver's price. It is configurable via
 * `PROPOSAL_MAX_DZD`. The upper bound keeps `priceDzd * 100` inside PostgreSQL's int4 column.
 */
export const DEFAULT_PROPOSAL_MAX_DZD = 10_000_000;
export const MAX_PROPOSAL_MAX_DZD = 21_474_836;

/** Show the customer a high-price warning above this multiple of the average or reference. */
export const DEFAULT_HIGH_PRICE_WARNING_MULTIPLE = 2;
/** Ask the provider to confirm a price above this multiple of the reference. */
export const DEFAULT_UNUSUAL_PRICE_MULTIPLE = 3;

/** The smallest number of explicit proposals, and providers, that may be published as a market. */
export const MIN_MARKET_PROPOSALS = 5;
export const MIN_MARKET_PROVIDERS = 3;

/** The rolling window of the market statistic. */
export const MARKET_WINDOW_DAYS = 30;

/** The Redis key the worker publishes and the API reads. One snapshot, both sides agree. */
export const MARKET_STATS_CACHE_KEY = "market:stats:v1";

export type ProposalPriceSource = "REFERENCE" | "PROPOSAL";

/** One configured band, as stored by an administrator. `enabled` defaults to false. */
export interface ProposalRangeConfig {
  readonly serviceType: ServiceType;
  readonly vehicleClass: VehicleClass;
  readonly enabled: boolean;
  readonly minBp: number;
  readonly maxBp: number;
}

/** The settings needed to compute bounds; kept separate so callers do not invent service keys. */
export interface ProposalRangeSettings {
  readonly enabled: boolean;
  readonly minBp: number;
  readonly maxBp: number;
}

/**
 * The bounds an offer was made under, snapshotted on the offer.
 *
 * With the range off (the default) the only bounds are the technical sanity checks: at least one
 * whole dinar and at most the configured ceiling. With a range enabled, `minDzd`/`maxDzd` are the
 * configured percentage limits. When no whole dinar exists inside an enabled band,
 * `maxDzd < minDzd` and only ACCEPT_REFERENCE is possible.
 */
export interface ProposalBounds {
  readonly referenceMinor: number;
  readonly minMinor: number;
  readonly maxMinor: number;
  readonly minDzd: number;
  readonly maxDzd: number;
  readonly rangeEnforced: boolean;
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
 * Compute the proposal bounds for an offer.
 *
 * The range is OFF by default: every positive whole-dinar price up to the technical ceiling is
 * accepted. When an administrator explicitly enables a configured band, the percentages apply
 * against the reference; the tariff's floor and hard cap are NOT applied here because ADR-0010's
 * cap constrains the reference only. The ceiling clamps both modes so a malformed request cannot
 * overflow the integer columns or invent an absurd price.
 */
export function proposalBounds(
  referenceMinor: number,
  range: ProposalRangeSettings,
  maxDzd: number = DEFAULT_PROPOSAL_MAX_DZD,
): ProposalBounds {
  if (!Number.isInteger(referenceMinor) || referenceMinor <= 0) {
    throw new OutOfRangeError(
      `referenceMinor must be a positive integer, received ${String(referenceMinor)}`,
    );
  }
  if (!Number.isInteger(maxDzd) || maxDzd <= 0 || maxDzd > MAX_PROPOSAL_MAX_DZD) {
    throw new OutOfRangeError(
      `proposal technical ceiling must be an integer between 1 and ${String(MAX_PROPOSAL_MAX_DZD)} DZD, received ${String(maxDzd)}`,
    );
  }
  if (
    !Number.isInteger(range.minBp) ||
    !Number.isInteger(range.maxBp) ||
    range.minBp <= 0 ||
    range.maxBp < range.minBp
  ) {
    throw new OutOfRangeError(
      `proposal band must satisfy 0 < minBp <= maxBp, received ${String(range.minBp)}..${String(range.maxBp)}`,
    );
  }

  const ceilingMinor = maxDzd * 100;
  if (!range.enabled) {
    return {
      referenceMinor,
      minMinor: 100,
      maxMinor: ceilingMinor,
      minDzd: 1,
      maxDzd,
      rangeEnforced: false,
    };
  }

  const rawMin = Math.ceil((referenceMinor * range.minBp) / 10_000);
  const rawMax = Math.floor((referenceMinor * range.maxBp) / 10_000);
  const minMinor = Math.min(Math.max(rawMin, 1), ceilingMinor);
  const maxMinor = Math.min(Math.max(rawMax, minMinor), ceilingMinor);
  return {
    referenceMinor,
    minMinor,
    maxMinor,
    minDzd: ceilDiv(minMinor, 100),
    maxDzd: Math.floor(maxMinor / 100),
    rangeEnforced: true,
  };
}

/** True when the bounds contain at least one whole-dinar price. */
export function hasWholeDinarProposal(bounds: ProposalBounds): boolean {
  return !bounds.rangeEnforced || bounds.maxDzd >= bounds.minDzd;
}

/**
 * Validate a provider's whole-dinar proposal and return it in minor units.
 *
 * Keeps only the technical sanity checks when the range is off: a positive whole number of dinars
 * no higher than the offer's snapshotted ceiling. When an administrator enabled optional bounds,
 * those bounds are enforced too. Throws with the accepted bounds in the message and details so the
 * provider app can render a specific error instead of "invalid input".
 */
export function proposalPriceMinor(priceDzd: number, bounds: ProposalBounds): number {
  if (!Number.isInteger(priceDzd) || priceDzd <= 0) {
    throw new OutOfRangeError(
      `a proposal must be a positive whole number of dinars, received ${String(priceDzd)}`,
      { minDzd: bounds.minDzd, maxDzd: bounds.maxDzd },
    );
  }
  const outOfBounds = bounds.rangeEnforced
    ? priceDzd < bounds.minDzd || priceDzd > bounds.maxDzd
    : priceDzd > bounds.maxDzd;
  if (!hasWholeDinarProposal(bounds) || outOfBounds) {
    const limit = bounds.rangeEnforced
      ? `between ${String(bounds.minDzd)} and ${String(bounds.maxDzd)} DZD`
      : `at most ${String(bounds.maxDzd)} DZD`;
    throw new OutOfRangeError(`a proposal must be ${limit}`, {
      minDzd: bounds.minDzd,
      maxDzd: bounds.maxDzd,
      priceDzd,
      rangeEnforced: bounds.rangeEnforced,
    });
  }
  return priceDzd * 100;
}

/** Validate a positive finite threshold multiple read from configuration. */
function assertPositiveMultiple(multiple: number, name: string): void {
  if (!Number.isFinite(multiple) || multiple <= 0) {
    throw new OutOfRangeError(
      `${name} must be a positive finite number, received ${String(multiple)}`,
    );
  }
}

/**
 * The customer-facing high-price threshold, in minor units.
 *
 * A proposal above this multiple of the reference OR of the published market average (when one
 * exists) is warned about. Using the LOWER of the two available thresholds is deliberately
 * conservative: a driver priced far above either benchmark is the case the protection exists for.
 */
export function highPriceThresholdMinor(
  referenceMinor: number,
  averageMeanMinor: number | null,
  multiple: number = DEFAULT_HIGH_PRICE_WARNING_MULTIPLE,
): number {
  if (!Number.isInteger(referenceMinor) || referenceMinor <= 0) {
    throw new OutOfRangeError(
      `referenceMinor must be a positive integer, received ${String(referenceMinor)}`,
    );
  }
  assertPositiveMultiple(multiple, "high-price multiple");
  const referenceThreshold = referenceMinor * multiple;
  if (averageMeanMinor === null) return referenceThreshold;
  if (!Number.isFinite(averageMeanMinor) || averageMeanMinor <= 0) {
    throw new OutOfRangeError(
      `averageMeanMinor must be a positive finite number or null, received ${String(averageMeanMinor)}`,
    );
  }
  return Math.min(referenceThreshold, averageMeanMinor * multiple);
}

/** True when a proposal is above the configurable high-price threshold. */
export function isHighPriceProposal(
  priceMinor: number,
  referenceMinor: number,
  averageMeanMinor: number | null,
  multiple: number = DEFAULT_HIGH_PRICE_WARNING_MULTIPLE,
): boolean {
  if (!Number.isInteger(priceMinor) || priceMinor <= 0) {
    throw new OutOfRangeError(
      `priceMinor must be a positive integer, received ${String(priceMinor)}`,
    );
  }
  return priceMinor > highPriceThresholdMinor(referenceMinor, averageMeanMinor, multiple);
}

/** The provider-side unusual-price threshold: above this multiple of the reference, confirm first. */
export function unusualPriceThresholdMinor(
  referenceMinor: number,
  multiple: number = DEFAULT_UNUSUAL_PRICE_MULTIPLE,
): number {
  if (!Number.isInteger(referenceMinor) || referenceMinor <= 0) {
    throw new OutOfRangeError(
      `referenceMinor must be a positive integer, received ${String(referenceMinor)}`,
    );
  }
  assertPositiveMultiple(multiple, "unusual-price multiple");
  return referenceMinor * multiple;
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
