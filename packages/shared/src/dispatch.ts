/**
 * Dispatch primitives.
 *
 * Candidate selection, offer ordering and fairness are decided here in pure form; the SQL that
 * actually fetches candidates from PostGIS lives in `apps/api` and is tested with a real database,
 * because the interesting races are database races (ADR-0015).
 */

import type { ServiceType } from "./types.js";
import { OutOfRangeError } from "./errors.js";

export interface DispatchCandidate {
  readonly providerId: string;
  /** Routing distance from OSRM, or straight-line metres when routing was unavailable. */
  readonly distanceMeters: number;
  readonly etaSeconds: number;
  readonly services: readonly ServiceType[];
  /** 0..1, higher = more deserving of an offer. */
  readonly fairnessScore: number;
  readonly online: boolean;
}

export interface DispatchPolicy {
  /** Offer rounds before escalating to an admin. */
  readonly maxRounds: number;
  /** Offers sent simultaneously in one round. */
  readonly batchSize: number;
  /** How long a provider has to answer, in seconds. */
  readonly offerTimeoutSeconds: number;
  /** Maximum search radius, in metres. */
  readonly maxRadiusMeters: number;
}

export const DEFAULT_DISPATCH_POLICY: DispatchPolicy = {
  maxRounds: 5,
  batchSize: 3,
  offerTimeoutSeconds: 45,
  maxRadiusMeters: 20_000,
};

/** Keep only the providers who can actually do the job and are currently online. */
export function eligibleCandidates(
  candidates: readonly DispatchCandidate[],
  requiredServices: readonly ServiceType[],
): readonly DispatchCandidate[] {
  return candidates.filter(
    (c) => c.online && requiredServices.every((s) => c.services.includes(s)),
  );
}

/**
 * Order candidates for the next round of offers.
 *
 * Distance dominates (the customer is waiting), but a provider who just declined or is being offered
 * every job gets a penalty so the same nearby provider is not offered repeatedly while others idle.
 */
export function rankCandidates(
  candidates: readonly DispatchCandidate[],
  distanceWeightBp = 7000,
  fairnessWeightBp = 3000,
): readonly DispatchCandidate[] {
  if (
    !Number.isInteger(distanceWeightBp + fairnessWeightBp) ||
    distanceWeightBp + fairnessWeightBp !== 10000
  ) {
    throw new OutOfRangeError("distanceWeightBp + fairnessWeightBp must equal 10000");
  }
  if (candidates.length === 0) return [];

  const maxDistance = Math.max(...candidates.map((c) => c.distanceMeters), 1);
  const decorated = candidates.map((candidate, index) => ({
    candidate,
    index,
    score: computeRankScore(candidate, maxDistance, distanceWeightBp, fairnessWeightBp),
  }));

  // A stable sort by score, then by the original order, so the result is deterministic.
  return decorated
    .sort((a, b) => (b.score === a.score ? a.index - b.index : b.score - a.score))
    .map((d) => d.candidate);
}

function computeRankScore(
  candidate: DispatchCandidate,
  maxDistance: number,
  distanceWeightBp: number,
  fairnessWeightBp: number,
): number {
  const proximity = 1 - candidate.distanceMeters / maxDistance;
  const fairness = Math.min(1, Math.max(0, candidate.fairnessScore));
  return (proximity * distanceWeightBp + fairness * fairnessWeightBp) / 10000;
}

/**
 * The offer timeouts that must be enforced for this round: one per offer, all expiring after the
 * same relative timeout so a slow provider cannot be strung along.
 */
export function offerTimeouts(batchSize: number, policy: DispatchPolicy): readonly number[] {
  if (!Number.isInteger(batchSize) || batchSize < 0) {
    throw new OutOfRangeError(
      `batchSize must be a non-negative integer, received ${String(batchSize)}`,
    );
  }
  const size = Math.min(batchSize, policy.batchSize);
  return Array.from({ length: size }, () => policy.offerTimeoutSeconds);
}

/** True when dispatch has exhausted its rounds and must escalate to an admin. */
export function shouldEscalate(round: number, policy: DispatchPolicy): boolean {
  if (!Number.isInteger(round) || round < 0) {
    throw new OutOfRangeError(`round must be a non-negative integer, received ${String(round)}`);
  }
  return round >= policy.maxRounds;
}
