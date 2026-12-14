/**
 * Dispatch primitives — the pure half of the dispatch engine.
 *
 * Candidate selection, offer ordering and fairness are decided here in pure form; the SQL that
 * actually fetches candidates from PostGIS lives in `apps/api` and is tested with a real database,
 * because the interesting races are database races (ADR-0015).
 *
 * This module is the ONE definition of the dispatch policy and of the ranking rule. `apps/api` reads
 * the policy from here and overrides it from the environment; it must not re-declare the numbers,
 * because two copies of one rule drift and only one of them is ever exercised (found by review).
 */

import type { ServiceType } from "./types.js";
import { OutOfRangeError } from "./errors.js";

export interface RankableCandidate {
  /** Routing distance from OSRM, or straight-line metres when routing was unavailable. */
  readonly distanceMeters: number;
  /** 0..1, higher = more deserving of an offer. See {@link fairnessForLoad}. */
  readonly fairnessScore: number;
}

export interface DispatchCandidate extends RankableCandidate {
  readonly providerId: string;
  readonly etaSeconds: number;
  readonly services: readonly ServiceType[];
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
  readonly searchRadiusMeters: number;
  /** How many candidates to fetch and rank per round before offering the top `batchSize`. */
  readonly candidateLimit: number;
}

/**
 * The default policy, and the single definition of it.
 *
 * `apps/api` builds its policy from the environment on top of this object, so a deployment that sets
 * nothing behaves exactly like this — and a deployment that sets something has one place to look.
 */
export const DEFAULT_DISPATCH_POLICY: DispatchPolicy = {
  maxRounds: 5,
  batchSize: 5,
  offerTimeoutSeconds: 60,
  searchRadiusMeters: 20_000,
  candidateLimit: 20,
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
 * The fairness score for a provider's recent load.
 *
 * A provider who has taken no job recently scores 1; one who just finished a job scores 0.5; three
 * recent jobs score 0.25. It is monotone, bounded to 0..1, and needs no magic constant, so the
 * "the same nearby provider gets every job while others idle" problem is a number a test can check
 * rather than a sentence in a comment.
 *
 * `recentJobs` counts the jobs this provider WON inside the fairness window, so a provider who
 * declined or never answered is not punished for offers they never accepted.
 */
export function fairnessForLoad(recentJobs: number): number {
  if (!Number.isInteger(recentJobs) || recentJobs < 0) {
    throw new OutOfRangeError(
      `recentJobs must be a non-negative integer, received ${String(recentJobs)}`,
    );
  }
  return 1 / (1 + recentJobs);
}

/**
 * Order candidates for the next round of offers.
 *
 * Distance dominates (the customer is waiting), but a provider who just took a job gets a penalty so
 * the same nearby provider is not offered repeatedly while others idle. Generic over the candidate
 * type so `apps/api`'s PostGIS-shaped candidate uses this exact rule rather than a copy of it.
 */
export function rankCandidates<T extends RankableCandidate>(
  candidates: readonly T[],
  distanceWeightBp = 7000,
  fairnessWeightBp = 3000,
): readonly T[] {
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
  candidate: RankableCandidate,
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
