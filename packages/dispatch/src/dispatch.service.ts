/**
 * The dispatch engine: nearest-eligible-provider search, offers with timeouts, fairness, re-dispatch.
 *
 * The rule that overrides everything else (ADR-0015): TWO PROVIDERS MUST NEVER ACCEPT THE SAME JOB.
 * Everything in this module is built around one conditional UPDATE whose affected-row count decides
 * the winner, and a database constraint that catches the bug if the UPDATE is ever weakened. That
 * critical statement lives in `acceptance.service.ts`; this file's job is to make sure the right
 * providers are holding offers at all, and that a job is never silently left without one.
 *
 * Second rule (ADR-0010): the price is computed once, before dispatch, and is never recomputed. A
 * request leaves this engine with the snapshot it entered with.
 *
 * Third rule: a round is a BATCH. Offers are sent to the top `batchSize` candidates, and the next
 * round only runs when the previous one has run out of time — so a request is never in two rounds at
 * once, and no provider is offered the same job twice.
 */

import type pg from "pg";
import {
  DEFAULT_PROPOSAL_MAX_BP,
  DEFAULT_PROPOSAL_MAX_DZD,
  DEFAULT_PROPOSAL_MIN_BP,
  DEFAULT_DISPATCH_POLICY,
  PROBLEM_TO_SERVICE,
  PROVIDER_HELD_STATUSES,
  fairnessForLoad,
  pricingServiceFor,
  proposalBounds,
  rankCandidates,
  shouldEscalate,
  type Actor,
  type DispatchPolicy,
  type ProblemType,
  type RequestStatus,
  type VehicleClass,
} from "@roadhelp/shared";
import type { RequestStateMachine } from "./request-state-machine.js";
import type { RoutingPort } from "./routing.js";

/**
 * The SQL that finds eligible providers near a point.
 *
 * The pickup point is built with `ST_SetSRID(ST_MakePoint(...))` rather than a client-side
 * serialiser, because `node-postgres` has no geography serialiser and the coordinates must stay
 * query parameters (ADR-0003).
 *
 * Three filters that are each load-bearing:
 *
 *  - `pc.service_type = ANY($4)` and `pc.vehicle_class = $5` — a provider is eligible for a job only
 *    if they declared a capability for that service AND that vehicle class. A tow truck that only
 *    serves citadines must not be offered a 40-tonne breakdown (ADR-0015 §candidate eligibility).
 *  - `DISTINCT ON (p.id)` — the join to `provider_capabilities` produces one row per matching
 *    capability, and a provider able to serve two of the requested services would otherwise appear
 *    twice, be offered twice, and hit `offers_one_open_per_provider` mid-round.
 *  - the three `NOT EXISTS` — never offer a provider who already holds an open offer (a provider can
 *    only be in one place), never one who is already DRIVING TO or WORKING ON another job (the same
 *    rule, and the half of it that was missing: a provider holding an accepted job was still being
 *    offered new ones, and accepting a second would have left them holding two), and never re-offer
 *    a provider who already saw THIS request, whether they declined it or let it expire. Round 2
 *    therefore picks the next-best providers, not the same ones.
 *
 * The provider's own position comes out of the same query, so routing does not need a second round
 * trip per candidate.
 */
const CANDIDATE_SQL = `
  SELECT provider_id, provider_class, legal_name, crow_flies_m, lat, lng
  FROM (
    SELECT DISTINCT ON (p.id)
      p.id AS provider_id,
      p.provider_class,
      p.legal_name,
      ST_Distance(p.last_position, pickup.point) AS crow_flies_m,
      ST_Y(p.last_position::geometry) AS lat,
      ST_X(p.last_position::geometry) AS lng
    FROM providers p
    JOIN provider_capabilities pc ON pc.provider_id = p.id
    CROSS JOIN (SELECT ST_SetSRID(ST_MakePoint($1, $2), 4326)::geography AS point) pickup
    WHERE p.status = 'VERIFIED'
      AND p.is_online = true
      AND p.last_position IS NOT NULL
      AND ST_DWithin(p.last_position, pickup.point, $3)
      AND pc.service_type = ANY($4::service_type[])
      AND pc.vehicle_class = $5::text
      AND NOT EXISTS (
        SELECT 1 FROM offers o
        WHERE o.provider_id = p.id AND o.status IN ('OFFERED', 'PROPOSED')
      )
      AND NOT EXISTS (
        SELECT 1 FROM offers busy
          JOIN service_requests held ON held.id = busy.request_id
        WHERE busy.provider_id = p.id
          AND busy.status = 'ACCEPTED'
          AND held.status = ANY($8::request_status[])
      )
      AND NOT EXISTS (
        SELECT 1 FROM offers seen
        WHERE seen.request_id = $7 AND seen.provider_id = p.id
      )
    ORDER BY p.id
  ) deduplicated
  ORDER BY crow_flies_m
  LIMIT $6
`;

/** How much recent load counts against a provider's fairness. */
const FAIRNESS_WINDOW_HOURS = 24;

/**
 * One query per round, not one per candidate: the jobs a candidate won recently, which is what the
 * fairness term penalises.
 */
const RECENT_LOAD_SQL = `
  SELECT provider_id, count(*)::int AS recent_jobs
  FROM offers
  WHERE provider_id = ANY($1::uuid[])
    AND status = 'ACCEPTED'
    AND responded_at > now() - ($2::text || ' hours')::interval
  GROUP BY provider_id
`;

const INSERT_OFFER_SQL = `
  INSERT INTO offers (
    request_id, provider_id, rank, status, expires_at, distance_m, eta_s,
    reference_price_minor, range_min_minor, range_max_minor, service_type, range_enforced
  )
  VALUES ($1, $2, $3, 'OFFERED', now() + make_interval(secs => $4), $5, $6, $7, $8, $9, $10, $11)
  RETURNING id
`;

/**
 * The pricing facts an offer snapshots.
 *
 * Read once per round, not per candidate: every provider offered the same request must see the same
 * reference, band and pricing service, or two phones would show two different limits for one job.
 */
const PRICING_SQL = `
  SELECT (r.price_snapshot->>'totalMinor')::int AS reference_minor,
         COALESCE(pr.enabled, false) AS range_enabled,
         COALESCE(pr.min_bp, $3) AS min_bp,
         COALESCE(pr.max_bp, $4) AS max_bp
    FROM service_requests r
    LEFT JOIN proposal_ranges pr
      ON pr.service_type = $2::service_type AND pr.vehicle_class = r.vehicle_class
   WHERE r.id = $1
`;

const RECORD_OFFERED_PROVIDERS_SQL = `
  UPDATE service_requests
     SET offered_providers = COALESCE((
           SELECT array_agg(DISTINCT offered) FROM (
             SELECT unnest(offered_providers) AS offered
             UNION
             SELECT unnest($2::uuid[])
           ) combined
         ), offered_providers),
     dispatch_attempts = dispatch_attempts + 1
   WHERE id = $1
   RETURNING dispatch_attempts
`;

/** The request row a dispatch round needs, read in one trip. */
const LOAD_REQUEST_SQL = `
  SELECT id, customer_id, problem_type, vehicle_class, status, dispatch_attempts,
         search_radius_m, ST_Y(pickup::geometry) AS lat, ST_X(pickup::geometry) AS lng
  FROM service_requests WHERE id = $1
`;

export interface DispatchCandidate {
  readonly providerId: string;
  readonly providerClass: string;
  readonly legalName: string;
  readonly crowFliesMeters: number;
  readonly distanceMeters: number;
  readonly etaSeconds: number;
  /** 0..1 from {@link fairnessForLoad}: a provider who just took a job scores lower. */
  readonly fairnessScore: number;
  readonly recentJobs: number;
}

export interface DispatchRound {
  /** Which round of this request this was (1-based), 0 when no offer could be made. */
  readonly round: number;
  readonly candidates: readonly DispatchCandidate[];
  readonly offers: readonly { readonly offerId: string; readonly providerId: string }[];
  /** True when the request has no rounds left and an admin must take it. */
  readonly exhausted: boolean;
}

/** The policy actually in force: the shared defaults, overridden by the deployment's environment. */
export function buildPolicy(overrides: Partial<DispatchPolicy> = {}): DispatchPolicy {
  return { ...DEFAULT_DISPATCH_POLICY, ...overrides };
}

/**
 * What a dispatch round needs from its caller.
 *
 * Deliberately only the request id and the actor: the pickup point, the problem type and the vehicle
 * class are read from the REQUEST ROW, so a job payload — which a client or a stale queue job can
 * influence — can never tell dispatch where to send a provider.
 */
export interface DispatchRequest {
  readonly requestId: string;
  readonly actor: Actor;
}

/**
 * What a candidate search needs, once the request has been read.
 *
 * Exported so a test (or a caller that already holds the request) can search without a round.
 */
export interface DispatchContext {
  readonly requestId: string;
  readonly pickup: { readonly lat: number; readonly lng: number };
  readonly problemType: ProblemType;
  readonly vehicleClass: VehicleClass;
  readonly actor: Actor;
  /** A per-request widened radius; dispatch uses the larger of this and the policy default. */
  readonly searchRadiusMeters?: number | undefined;
}

export class DispatchService {
  constructor(
    private readonly pool: pg.Pool,
    private readonly routing: RoutingPort,
    private readonly state: RequestStateMachine,
    private readonly policy: DispatchPolicy = DEFAULT_DISPATCH_POLICY,
    private readonly proposalMaxDzd: number = DEFAULT_PROPOSAL_MAX_DZD,
  ) {}

  /**
   * Run one dispatch round for a request: find candidates, rank them, create the offers.
   *
   * A round runs only from `SEARCHING`, which is the state a request is in when no offers are open,
   * so two rounds can never overlap. Returns `{ round: 0 }` when no eligible provider exists at all —
   * a truthful "nobody is available", which the caller turns into an escalation, not a silent zero.
   */
  async runRound(request: DispatchRequest): Promise<DispatchRound> {
    const loaded = await this.loadRequest(request.requestId);
    if (loaded.status !== "SEARCHING") {
      throw new Error(
        `request ${request.requestId} is "${loaded.status}", not SEARCHING: a second round while ` +
          `offers are open would offer the same job twice (ROADMAP Phase 2: sequential offers)`,
      );
    }

    const context: DispatchContext = {
      requestId: request.requestId,
      pickup: { lat: loaded.lat, lng: loaded.lng },
      problemType: loaded.problemType,
      vehicleClass: loaded.vehicleClass,
      actor: request.actor,
      searchRadiusMeters: loaded.searchRadiusMeters ?? undefined,
    };

    const candidates = await this.findCandidates(context);

    const offers = await this.createOffers(context, candidates);
    // A round that finds nobody is reported through the return value (`round: 0`), not through a log
    // line: the caller — the HTTP route or the worker — is where a deployment's diagnostics live, and
    // this package deliberately carries no logging dependency of its own.
    return { ...offers, exhausted: shouldEscalate(offers.round, this.policy) };
  }

  /** The request row a round needs, or a loud failure naming the request. */
  private async loadRequest(requestId: string): Promise<{
    customerId: string;
    problemType: ProblemType;
    vehicleClass: VehicleClass;
    status: RequestStatus;
    lat: number;
    lng: number;
    searchRadiusMeters: number | null;
  }> {
    const result = await this.pool.query<{
      customer_id: string;
      problem_type: ProblemType;
      vehicle_class: VehicleClass;
      status: RequestStatus;
      lat: number;
      lng: number;
      search_radius_m?: number | null;
    }>(LOAD_REQUEST_SQL, [requestId]);
    const row = result.rows[0];
    if (row === undefined) {
      throw new Error(
        `no request with id ${requestId}; a dispatch round on a missing request is a bug`,
      );
    }
    return {
      customerId: row.customer_id,
      problemType: row.problem_type,
      vehicleClass: row.vehicle_class,
      status: row.status,
      lat: Number(row.lat),
      lng: Number(row.lng),
      searchRadiusMeters:
        row.search_radius_m === null || row.search_radius_m === undefined
          ? null
          : Number(row.search_radius_m),
    };
  }

  /** Eligible providers near a pickup point, ranked, with real road distances and a real fairness term. */
  async findCandidates(context: DispatchContext): Promise<readonly DispatchCandidate[]> {
    const services = PROBLEM_TO_SERVICE[context.problemType];
    const result = await this.pool.query<{
      provider_id: string;
      provider_class: string;
      legal_name: string;
      crow_flies_m: number;
      lat: number;
      lng: number;
    }>(CANDIDATE_SQL, [
      context.pickup.lng,
      context.pickup.lat,
      Math.max(context.searchRadiusMeters ?? 0, this.policy.searchRadiusMeters),
      [...services],
      context.vehicleClass,
      this.policy.candidateLimit,
      context.requestId,
      // The statuses in which a provider is already committed to another job (shared):
      // ACCEPTED, EN_ROUTE, ARRIVED, LOADING, IN_PROGRESS. A provider in any of them cannot be
      // offered a second one.
      [...PROVIDER_HELD_STATUSES],
    ]);

    // One query for every candidate's recent load, so the fairness term is a fact rather than a
    // constant (found by review: a constant 0.5 made the 0.3 weight inert).
    const recentJobs = await this.recentLoad(result.rows.map((row) => row.provider_id));

    const candidates: DispatchCandidate[] = [];
    for (const row of result.rows) {
      // Road distance, not crow-flies: the customer is waiting on roads, and OSRM is the authority
      // (ADR-0011). RoutingUnavailableError propagates — the round fails loudly instead of ranking on
      // a guess.
      const road = await this.routing.route({
        from: context.pickup,
        to: { lat: Number(row.lat), lng: Number(row.lng) },
      });
      const jobs = recentJobs.get(row.provider_id) ?? 0;
      candidates.push({
        providerId: row.provider_id,
        providerClass: row.provider_class,
        legalName: row.legal_name,
        crowFliesMeters: Number(row.crow_flies_m),
        distanceMeters: road.distanceMeters,
        etaSeconds: road.durationSeconds,
        fairnessScore: fairnessForLoad(jobs),
        recentJobs: jobs,
      });
    }
    return rankCandidates(candidates);
  }

  /** Jobs won inside the fairness window, by provider id. */
  private async recentLoad(providerIds: readonly string[]): Promise<Map<string, number>> {
    const load = new Map<string, number>();
    if (providerIds.length === 0) return load;
    const result = await this.pool.query<{ provider_id: string; recent_jobs: number }>(
      RECENT_LOAD_SQL,
      [providerIds, String(FAIRNESS_WINDOW_HOURS)],
    );
    for (const row of result.rows) load.set(row.provider_id, Number(row.recent_jobs));
    return load;
  }

  /**
   * Create the offers for the top candidates of a round, all in ONE transaction.
   *
   * Atomic because a partial round is a broken round: three offers out, a unique violation on the
   * fourth, and the request is left with offers that no timeout will ever re-dispatch (found by
   * review — the inserts used to run outside any transaction).
   *
   * A provider who acquired another open offer between the candidate query and this insert simply
   * gets skipped: that is the round losing a candidate to a concurrent round, not an error.
   */
  async createOffers(
    context: DispatchContext,
    candidates: readonly DispatchCandidate[],
  ): Promise<Omit<DispatchRound, "exhausted">> {
    const chosen = candidates.slice(0, this.policy.batchSize);
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");

      const pricing = await client.query<{
        reference_minor: number;
        range_enabled: boolean;
        min_bp: number;
        max_bp: number;
      }>(PRICING_SQL, [
        context.requestId,
        pricingServiceFor(context.problemType),
        DEFAULT_PROPOSAL_MIN_BP,
        DEFAULT_PROPOSAL_MAX_BP,
      ]);
      const price = pricing.rows[0];
      if (price === undefined) {
        throw new Error(
          `request ${context.requestId} has no pricing row; an offer without a reference price ` +
            `is a bug rather than a state`,
        );
      }
      const bounds = proposalBounds(
        Number(price.reference_minor),
        {
          enabled: price.range_enabled === true,
          minBp: Number(price.min_bp),
          maxBp: Number(price.max_bp),
        },
        this.proposalMaxDzd,
      );

      const offers: { offerId: string; providerId: string }[] = [];
      for (const [index, candidate] of chosen.entries()) {
        try {
          const inserted = await client.query<{ id: string }>(INSERT_OFFER_SQL, [
            context.requestId,
            candidate.providerId,
            index + 1,
            this.policy.offerTimeoutSeconds,
            Math.round(candidate.distanceMeters),
            Math.round(candidate.etaSeconds),
            bounds.referenceMinor,
            bounds.minMinor,
            bounds.maxMinor,
            pricingServiceFor(context.problemType),
            bounds.rangeEnforced,
          ]);
          const offerId = inserted.rows[0]?.["id"];
          if (offerId === undefined) {
            throw new Error("the offer insert reported no row");
          }
          offers.push({ offerId, providerId: candidate.providerId });
        } catch (error) {
          // 23505 = a partial unique index (offers_one_open_per_provider, or a second accepted offer)
          // said no. Losing one candidate to a concurrent round is normal; aborting the round is not.
          if (!isUniqueViolation(error)) throw error;
        }
      }

      const attempts = (
        await client.query<{ dispatch_attempts: number }>(RECORD_OFFERED_PROVIDERS_SQL, [
          context.requestId,
          offers.map((offer) => offer.providerId),
        ])
      ).rows[0]?.["dispatch_attempts"];

      // The request is OFFERED exactly while offers are open: that is what makes "one round at a
      // time" a state-machine fact rather than a code comment.
      if (offers.length > 0) {
        await this.state.transition(
          context.requestId,
          "OFFERED",
          { id: null, role: "SYSTEM" },
          { from: "SEARCHING", reason: `dispatch round: ${String(offers.length)} offer(s) sent` },
          client,
        );
      }

      await client.query("COMMIT");
      return {
        round: offers.length > 0 ? Number(attempts) : 0,
        candidates: chosen,
        offers,
      };
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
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

  /**
   * Expire every offer whose timeout has passed, so a slow provider cannot hold the job.
   *
   * A missing `requestId` expires the whole board (the worker's timer); passing one expires only that
   * request's offers (a targeted cleanup after an acceptance).
   */
  async expireOverdueOffers(requestId?: string): Promise<number> {
    const updated = await this.pool.query(
      `UPDATE offers SET status = 'EXPIRED', responded_at = now()
       WHERE status = 'OFFERED' AND expires_at < now()
         AND ($1::uuid IS NULL OR request_id = $1)`,
      [requestId ?? null],
    );
    return updated.rowCount ?? 0;
  }
}

/** PostgreSQL unique-violation, the one error a concurrent dispatch round legitimately produces. */
export function isUniqueViolation(error: unknown): boolean {
  return (
    typeof error === "object" && error !== null && (error as { code?: unknown }).code === "23505"
  );
}

export { rankCandidates, shouldEscalate };
