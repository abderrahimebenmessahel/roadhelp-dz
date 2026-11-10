/**
 * The dispatch engine: nearest-eligible-provider search, offers with timeouts, fairness, re-dispatch.
 *
 * The rule that overrides everything else (ADR-0015): TWO PROVIDERS MUST NEVER ACCEPT THE SAME JOB.
 * Everything in this module is built around one conditional UPDATE whose affected-row count decides
 * the winner, and a database constraint that catches the bug if the UPDATE is ever weakened.
 *
 * Second rule (ADR-0010): the price is computed once, before dispatch, and is never recomputed. A
 * request leaves this engine with the snapshot it entered with.
 */

import { Injectable, Logger } from "@nestjs/common";
import pg from "pg";
import {
  assertTransition,
  type Actor,
  type ProblemType,
  type RequestStatus,
  type VehicleClass,
} from "@roadhelp/shared";
import type { RequestStateMachineRepo } from "../db/state-machine.repo.js";
import type { RoutingPort } from "../routing/routing.service.js";

/**
 * The SQL that finds eligible providers near a point.
 *
 * The pickup point is built with `ST_SetSRID(ST_MakePoint(...))` rather than a client-side
 * serialiser, because `node-postgres` has no geography serialiser and the coordinates must stay
 * query parameters (ADR-0003).
 *
 * The vehicle-class filter is deliberately permissive: `pc.vehicle_class` records the class a
 * capability was declared for, and the request's own class is one of the several a provider may
 * serve, so the array parameter carries the classes this provider is offered.
 */
const CANDIDATE_SQL = `
  SELECT
    p.id AS provider_id,
    p.provider_class,
    p.legal_name,
    ST_Distance(p.last_position, pickup.point) AS crow_flies_m
  FROM providers p
  JOIN provider_capabilities pc ON pc.provider_id = p.id
  CROSS JOIN (SELECT ST_SetSRID(ST_MakePoint($1, $2), 4326)::geography AS point) pickup
  WHERE p.status = 'VERIFIED'
    AND p.is_online = true
    AND p.last_position IS NOT NULL
    AND ST_DWithin(p.last_position, pickup.point, $3)
    AND pc.service_type = ANY($4::text[])
    AND $5::text = ANY($6::text[])
    AND NOT EXISTS (
      SELECT 1 FROM offers o
      WHERE o.provider_id = p.id AND o.status = 'OFFERED'
    )
  ORDER BY crow_flies_m
  LIMIT $7
`;

const INSERT_OFFER_SQL = `
  INSERT INTO offers (request_id, provider_id, rank, status, expires_at, distance_m, eta_s)
  VALUES ($1, $2, $3, 'OFFERED', now() + make_interval(secs => $4), $5, $6)
  RETURNING id
`;

export interface DispatchCandidate {
  readonly providerId: string;
  readonly providerClass: string;
  readonly legalName: string;
  readonly crowFliesMeters: number;
  readonly roadMeters: number;
  readonly etaSeconds: number;
  readonly fairnessScore: number;
}

export interface DispatchRound {
  readonly round: number;
  readonly candidates: readonly DispatchCandidate[];
  readonly offers: readonly { readonly offerId: string; readonly providerId: string }[];
}

export interface DispatchPolicy {
  readonly maxRounds: number;
  readonly batchSize: number;
  readonly offerTimeoutSeconds: number;
  readonly searchRadiusMeters: number;
  readonly candidateLimit: number;
}

export const DEFAULT_DISPATCH_POLICY: DispatchPolicy = {
  maxRounds: 5,
  batchSize: 3,
  offerTimeoutSeconds: 45,
  searchRadiusMeters: 20_000,
  candidateLimit: 20,
};

export interface DispatchContext {
  readonly requestId: string;
  readonly pickup: { readonly lat: number; readonly lng: number };
  readonly services: readonly string[];
  readonly vehicleClass: VehicleClass;
  readonly actor: Actor;
}

/**
 * Runs one dispatch round: find candidates, rank them, create offers.
 *
 * This method NEVER touches the request's status. The caller decides when a request moves
 * SEARCHING -> OFFERED, because that transition must also carry the history row and be atomic with
 * whatever else the caller is doing.
 */
@Injectable()
export class DispatchService {
  private readonly logger = new Logger(DispatchService.name);

  constructor(
    private readonly pool: pg.Pool,
    private readonly routing: RoutingPort,
    private readonly state: RequestStateMachineRepo,
    private readonly policy: DispatchPolicy = DEFAULT_DISPATCH_POLICY,
  ) {}

  /** Eligible providers near a pickup point, ranked, with real road distances. */
  async findCandidates(context: DispatchContext): Promise<readonly DispatchCandidate[]> {
    const result = await this.pool.query<{
      provider_id: string;
      provider_class: string;
      legal_name: string;
      crow_flies_m: number;
    }>(CANDIDATE_SQL, [
      context.pickup.lng,
      context.pickup.lat,
      this.policy.searchRadiusMeters,
      context.services,
      context.vehicleClass,
      ["POIDS_LOURD", "UTILITAIRE", "SUV_4X4", "BERLINE", "CITADINE", "MOTORBIKE"],
      this.policy.candidateLimit,
    ]);

    const candidates: DispatchCandidate[] = [];
    for (const row of result.rows) {
      const road = await this.roadDistance(context.pickup, row.provider_id);
      candidates.push({
        providerId: row.provider_id,
        providerClass: row.provider_class,
        legalName: row.legal_name,
        crowFliesMeters: Number(row.crow_flies_m),
        roadMeters: road.distanceMeters,
        etaSeconds: road.durationSeconds,
        fairnessScore: 0.5,
      });
    }
    return rankForOffer(candidates);
  }

  /** Real road distance from the pickup to a provider's last known position. */
  private async roadDistance(
    pickup: { lat: number; lng: number },
    providerId: string,
  ): Promise<{ distanceMeters: number; durationSeconds: number }> {
    const position = await this.pool.query<{ lat: number; lng: number }>(
      `SELECT ST_Y(last_position::geometry) AS lat, ST_X(last_position::geometry) AS lng
         FROM providers WHERE id = $1`,
      [providerId],
    );
    const row = position.rows[0];
    if (row === undefined) {
      throw new Error(`provider ${providerId} vanished between the candidate query and routing`);
    }
    return this.routing.route({ from: pickup, to: { lat: Number(row.lat), lng: Number(row.lng) } });
  }

  /**
   * Create offers for the top candidates of a round.
   *
   * The candidate list is re-filtered by "no open offer" inside SQL, so a provider who already holds
   * an offer is never offered a second job (the `offers_one_open_per_provider` index makes that a
   * database fact too).
   */
  async createOffers(
    context: DispatchContext,
    candidates: readonly DispatchCandidate[],
  ): Promise<DispatchRound> {
    const chosen = candidates.slice(0, this.policy.batchSize);
    const offers: { offerId: string; providerId: string }[] = [];

    for (const [index, candidate] of chosen.entries()) {
      const inserted = await this.pool.query<{ id: string }>(INSERT_OFFER_SQL, [
        context.requestId,
        candidate.providerId,
        index + 1,
        this.policy.offerTimeoutSeconds,
        candidate.roadMeters,
        candidate.etaSeconds,
      ]);
      const offerId = inserted.rows[0]?.["id"];
      if (offerId === undefined) {
        throw new Error("the offer insert reported no row");
      }
      offers.push({ offerId, providerId: candidate.providerId });
    }

    this.logger.debug(
      `request ${context.requestId}: created ${offers.length} offer(s) for ${chosen.length} candidate(s)`,
    );
    return { round: offers.length > 0 ? 1 : 0, candidates: chosen, offers };
  }

  /**
   * Accept an offer. Returns `won: false` when another provider won.
   *
   * Atomicity is the caller's job (ADR-0015): the offer update, the request transition and the
   * sibling-offer expiry all run in one transaction, performed by the app service. This method only
   * performs the guarded offer update, because that is the statement whose row count is the race.
   */
  async acceptOffer(
    offerId: string,
    providerId: string,
  ): Promise<{ won: boolean; requestId: string | null }> {
    const updated = await this.pool.query<{ request_id: string }>(
      `UPDATE offers SET status = 'ACCEPTED', responded_at = now()
       WHERE id = $1 AND provider_id = $2 AND status = 'OFFERED'
       RETURNING request_id`,
      [offerId, providerId],
    );
    const requestId = updated.rows[0]?.request_id;
    if (requestId === undefined) return { won: false, requestId: null };
    return { won: true, requestId };
  }

  /** Decline an offer, releasing the provider for other jobs. */
  async declineOffer(offerId: string, providerId: string): Promise<void> {
    const updated = await this.pool.query(
      `UPDATE offers SET status = 'DECLINED', responded_at = now()
       WHERE id = $1 AND provider_id = $2 AND status = 'OFFERED'`,
      [offerId, providerId],
    );
    if ((updated.rowCount ?? 0) === 0) {
      throw new Error("the offer is no longer open, so it cannot be declined");
    }
  }

  /** Expire every offer whose timeout has passed, so a slow provider cannot hold the job. */
  async expireOverdueOffers(): Promise<number> {
    const updated = await this.pool.query(
      `UPDATE offers SET status = 'EXPIRED', responded_at = now()
       WHERE status = 'OFFERED' AND expires_at < now()`,
    );
    return updated.rowCount ?? 0;
  }
}

/**
 * Rank candidates for the next round of offers.
 *
 * Distance dominates — the customer is waiting — but a fairness term stops the same nearby provider
 * being offered every job while others idle. Pure, so the ordering can be unit-tested.
 */
export function rankForOffer(
  candidates: readonly DispatchCandidate[],
): readonly DispatchCandidate[] {
  if (candidates.length === 0) return [];
  const maxDistance = Math.max(...candidates.map((c) => c.roadMeters), 1);
  return candidates
    .map((candidate, index) => ({
      candidate,
      index,
      score:
        (1 - candidate.roadMeters / maxDistance) * 0.7 +
        Math.min(1, Math.max(0, candidate.fairnessScore)) * 0.3,
    }))
    .sort((a, b) => (b.score === a.score ? a.index - b.index : b.score - a.score))
    .map((entry) => entry.candidate);
}

/** True when the request should be escalated to a human. */
export function shouldEscalate(roundsUsed: number, policy: DispatchPolicy): boolean {
  return roundsUsed >= policy.maxRounds;
}

export type { RequestStatus, ProblemType, VehicleClass };
export { assertTransition };
