/**
 * The provider's own job surface (docs/API-DESIGN.md §4).
 *
 *   GET   /v1/providers/me/offers           the offers this provider must answer
 *   POST  /v1/providers/me/location         a position update (throttled, precision-bounded)
 *   PATCH /v1/providers/me/availability      online/offline, which is what makes them findable
 *
 * The rule this file enforces about location (docs/SECURITY.md §5): a position is stored at the
 * precision the purpose needs, and no more. While a provider holds a job, the customer's map needs
 * five decimals; between jobs, three decimals (~110 m) is enough to be found by dispatch and is what
 * the retention job will eventually purge. Storing full precision for an idle provider all day would
 * be tracking someone for no reason.
 */

import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Inject,
  Logger,
  Param,
  Patch,
  Post,
  UseGuards,
} from "@nestjs/common";
import pg from "pg";
import {
  DomainError,
  isRequestStatus,
  PROVIDER_HELD_STATUSES,
  statusAfterProviderCancellation,
  unusualPriceThresholdMinor,
} from "@roadhelp/shared";
import type { DispatchQueuePort, RequestStateMachine } from "@roadhelp/dispatch";
import { dispatchJobFor } from "@roadhelp/dispatch";
import { CurrentCaller, requireCaller } from "../audit/caller.decorator.js";
import type { Caller } from "../audit/audit-log.service.js";
import { ENV_TOKEN, PG_POOL } from "../app.tokens.js";
import type { Env } from "../config/env.schema.js";
import { RealtimeGateway } from "../realtime/realtime.gateway.js";
import { PositionIngest } from "../realtime/position.ingest.js";
import {
  parseAvailability,
  parseLocation,
  parseProviderJobStatus,
  parseRequestId,
} from "./request.schemas.js";
import { DISPATCH_QUEUE, REQUEST_STATE_MACHINE } from "./tokens.js";
import type { MarketStatsService } from "../market/market.service.js";
import { MARKET_STATS } from "../market/tokens.js";
import { RateLimit, RateLimitGuard } from "./rate-limit.guard.js";
import { providerIdFor as providerScopeFor } from "./provider-scope.js";
import { coarsen } from "./coords.js";

const OK = HttpStatus.OK;

/**
 * The location route is the one a provider app polls: its budget is per MINUTE (120 = two a second),
 * and the route's own five-second throttle is the tighter of the two. Both are needed — the guard
 * bounds a client that ignores the throttle, and the throttle bounds the write rate inside the
 * budget (found by the Phase 2 security audit: neither existed on this route).
 */
const LOCATION_PER_MINUTE = 120;

/**
 * Moving a job forward is a deliberate tap, not a poll: a generous budget per minute, the same shape
 * the offer routes use, so a provider app that retries hard cannot turn into a state machine flood.
 */
const JOB_STATUS_PER_MINUTE = 30;

/**
 * Reading the open offers is cheap per call but this is the route a provider app polls, so it gets a
 * generous per-minute budget of its own — its own, not a slice of one shared bucket.
 */
const READ_PER_MINUTE = 120;

@Controller("providers")
@UseGuards(RateLimitGuard)
export class ProviderJobsController {
  /** Customer-contact reads are logged: it is the one route that reveals another person's number. */
  private readonly logger = new Logger(ProviderJobsController.name);

  constructor(
    @Inject(PG_POOL) private readonly pool: pg.Pool,
    @Inject(RealtimeGateway) private readonly realtime: RealtimeGateway,
    @Inject(PositionIngest) private readonly positions: PositionIngest,
    @Inject(REQUEST_STATE_MACHINE) private readonly state: RequestStateMachine,
    @Inject(DISPATCH_QUEUE) private readonly queue: DispatchQueuePort,
    @Inject(ENV_TOKEN) private readonly env: Env,
    @Inject(MARKET_STATS) private readonly market: MarketStatsService,
  ) {}

  /** The open offers this provider must answer, nearest first. */
  @Get("me/offers")
  // Budgeted like every other dispatch route: this is a join over `offers` and `service_requests`,
  // and a provider app that polls it in a loop is the exact shape of request that is cheap for the
  // client and expensive for the platform (KL-29's per-route list named this route but the decorator
  // was never added).
  @RateLimit(READ_PER_MINUTE, 60)
  async offers(@CurrentCaller() caller: Caller | null): Promise<unknown> {
    const user = requireCaller(caller);
    const providerId = await this.providerIdFor(user.userId, user.role);

    const result = await this.pool.query<{
      id: string;
      request_id: string;
      rank: number;
      expires_at: Date;
      distance_m: number | null;
      eta_s: number | null;
      status: string;
      problem_type: string;
      vehicle_class: string;
      lat: number;
      lng: number;
      destination_lat: number | null;
      destination_lng: number | null;
      price_snapshot: unknown;
      trip_distance_m: number | null;
      wilaya: string | null;
      reference_price_minor: number;
      range_min_minor: number;
      range_max_minor: number;
      range_enforced: boolean;
      service_type: string;
      proposal_id: string | null;
      proposal_price_minor: number | null;
      proposal_source: string | null;
      proposal_expires_at: Date | null;
    }>(
      `SELECT o.id, o.request_id, o.rank, o.expires_at, o.distance_m, o.eta_s, o.status,
              r.problem_type, r.vehicle_class, r.price_snapshot,
              r.distance_m AS trip_distance_m, r.wilaya,
              o.reference_price_minor, o.range_min_minor, o.range_max_minor, o.range_enforced,
              o.service_type,
              p.id AS proposal_id, p.price_minor AS proposal_price_minor,
              p.price_source AS proposal_source, p.expires_at AS proposal_expires_at,
              ST_Y(r.pickup::geometry) AS lat, ST_X(r.pickup::geometry) AS lng,
              ST_Y(r.destination::geometry) AS destination_lat,
              ST_X(r.destination::geometry) AS destination_lng
         FROM offers o
         JOIN service_requests r ON r.id = o.request_id
         LEFT JOIN offer_proposals p ON p.offer_id = o.id AND p.status = 'ACTIVE'
        WHERE o.provider_id = $1 AND o.status IN ('OFFERED', 'PROPOSED')
        ORDER BY o.distance_m NULLS LAST, o.rank`,
      [providerId],
    );

    const offers = await Promise.all(
      result.rows.map(async (row) => ({
        offerId: row.id,
        requestId: row.request_id,
        rank: row.rank,
        expiresAt: row.proposal_expires_at ?? row.expires_at,
        distanceMeters: row.distance_m,
        etaSeconds: row.eta_s,
        status: row.status,
        problemType: row.problem_type,
        vehicleClass: row.vehicle_class,
        price: row.price_snapshot,
        referencePriceMinor: Number(row.reference_price_minor),
        unusualPriceAboveMinor: unusualPriceThresholdMinor(
          Number(row.reference_price_minor),
          this.env.PROPOSAL_UNUSUAL_MULTIPLE,
        ),
        range: {
          minMinor: Number(row.range_min_minor),
          maxMinor: Number(row.range_max_minor),
          minDzd: Math.ceil(Number(row.range_min_minor) / 100),
          maxDzd: Math.floor(Number(row.range_max_minor) / 100),
          serviceType: row.service_type,
          enforced: row.range_enforced === true,
        },
        proposal:
          row.proposal_id === null
            ? null
            : {
                proposalId: row.proposal_id,
                priceMinor: Number(row.proposal_price_minor ?? 0),
                priceSource: row.proposal_source,
                expiresAt: row.proposal_expires_at,
              },
        // COARSENED: an unanswered offer does not reveal the customer's doorway. Selection and the
        // held-job routes are where the exact point appears (docs/SECURITY.md §5).
        pickup: coarsen({ lat: Number(row.lat), lng: Number(row.lng) }),
        destination:
          row.destination_lat === null
            ? null
            : coarsen({ lat: Number(row.destination_lat), lng: Number(row.destination_lng) }),
        marketAverage: await this.market.cellFor(
          row.vehicle_class as never,
          Number(row.trip_distance_m ?? 0),
          row.wilaya,
        ),
      })),
    );
    return { offers };
  }

  /**
   * The provider's recent proposals, for the waiting and result screens.
   *
   * ACTIVE means "waiting for the customer". SELECTED carries the exact pickup because the provider
   * now holds the job; every other outcome is a result, never a second chance to undercut somebody.
   */
  @Get("me/proposals")
  @RateLimit(READ_PER_MINUTE, 60)
  async recentProposals(@CurrentCaller() caller: Caller | null): Promise<unknown> {
    const user = requireCaller(caller);
    const providerId = await this.providerIdFor(user.userId, user.role);
    const result = await this.pool.query<{
      id: string;
      offer_id: string;
      request_id: string;
      price_minor: number;
      price_source: string;
      status: string;
      created_at: Date;
      expires_at: Date;
      offer_status: string;
      request_status: string;
      pickup_lat: number;
      pickup_lng: number;
      destination_lat: number | null;
      destination_lng: number | null;
    }>(
      `SELECT p.id, p.offer_id, p.request_id, p.price_minor, p.price_source, p.status,
              p.created_at, p.expires_at, o.status AS offer_status, r.status::text AS request_status,
              ST_Y(r.pickup::geometry) AS pickup_lat, ST_X(r.pickup::geometry) AS pickup_lng,
              ST_Y(r.destination::geometry) AS destination_lat,
              ST_X(r.destination::geometry) AS destination_lng
         FROM offer_proposals p
         JOIN offers o ON o.id = p.offer_id
         JOIN service_requests r ON r.id = p.request_id
        WHERE p.provider_id = $1
        ORDER BY p.created_at DESC
        LIMIT 10`,
      [providerId],
    );
    return {
      proposals: result.rows.map((row) => {
        const selected = row.status === "SELECTED";
        return {
          proposalId: row.id,
          offerId: row.offer_id,
          requestId: row.request_id,
          priceMinor: Number(row.price_minor),
          priceSource: row.price_source,
          status: row.status,
          createdAt: row.created_at,
          expiresAt: row.expires_at,
          requestStatus: row.request_status,
          pickup: selected
            ? { lat: Number(row.pickup_lat), lng: Number(row.pickup_lng) }
            : coarsen({ lat: Number(row.pickup_lat), lng: Number(row.pickup_lng) }),
          destination:
            row.destination_lat === null
              ? null
              : selected
                ? { lat: Number(row.destination_lat), lng: Number(row.destination_lng) }
                : coarsen({ lat: Number(row.destination_lat), lng: Number(row.destination_lng) }),
        };
      }),
    };
  }

  /**
   * The customer's phone number, for the provider HOLDING the job.
   *
   * The button it feeds is the one a driver uses at the roadside ("I cannot find you"), and the rule
   * it enforces is the one `docs/ASSUMPTIONS.md` recorded as a candidate: revealed only to the
   * provider holding the job, never cached, and read per request. An ACCEPTED offer on a request in a
   * held status is the same proof `jobStatus` uses; a provider who does not hold the job is refused
   * with 403 rather than told whether a request exists.
   *
   * The read is logged with the request id and the provider id (not the number): an access that
   * leaves a trace is what makes "who called whom" answerable later. Persisting it in `audit_log`
   * needs a new event type and is recorded as a KNOWN-LIMIT until that migration exists.
   */
  @Get("me/jobs/:id/customer-contact")
  @RateLimit(JOB_STATUS_PER_MINUTE, 60)
  async customerContact(
    @Param("id") rawRequestId: string,
    @CurrentCaller() caller: Caller | null,
  ): Promise<unknown> {
    const user = requireCaller(caller);
    const requestId = parseRequestId(rawRequestId);
    const providerId = await this.providerIdFor(user.userId, user.role);

    const result = await this.pool.query<{ phone_e164: string }>(
      `SELECT u.phone_e164
         FROM offers o
         JOIN service_requests r ON r.id = o.request_id
         JOIN users u ON u.id = r.customer_id
        WHERE o.provider_id = $1 AND o.request_id = $2 AND o.status = 'ACCEPTED'
          AND r.status = ANY($3::request_status[])`,
      [providerId, requestId, [...PROVIDER_HELD_STATUSES]],
    );
    const phone = result.rows[0]?.phone_e164;
    if (phone === undefined) {
      throw new DomainError(
        "forbidden",
        "the customer's contact is visible only to the provider holding the job",
      );
    }
    this.logger.log(`customer contact revealed for request ${requestId} to provider ${providerId}`);
    return { phone };
  }

  /**
   * A position update.
   *
   * Throttled to one every five seconds by the gateway, and stored at the precision the current job
   * state justifies. A position for a request the provider does not hold is ignored: the customer's
   * map must show the provider who is coming, not whoever is nearby.
   */
  @Post("me/location")
  @HttpCode(OK)
  @RateLimit(LOCATION_PER_MINUTE, 60)
  async location(@Body() body: unknown, @CurrentCaller() caller: Caller | null): Promise<unknown> {
    const user = requireCaller(caller);
    const input = parseLocation(body);
    const providerId = await this.providerIdFor(user.userId, user.role);

    const held = await this.pool.query<{ request_id: string }>(
      `SELECT o.request_id FROM offers o JOIN service_requests r ON r.id = o.request_id
        WHERE o.provider_id = $1 AND o.status = 'ACCEPTED' AND r.status = ANY($2::request_status[])`,
      [providerId, [...PROVIDER_HELD_STATUSES]],
    );
    const activeRequest = held.rows[0]?.request_id ?? null;

    // THE ONE INGEST (KL-39): throttle, reduce, STORE. The socket path calls the same method, so
    // the fallback cannot be the unthrottled path and the stored row cannot disagree with the
    // broadcast.
    const accepted = await this.positions.acceptPosition(
      providerId,
      input,
      activeRequest !== null,
      Date.now(),
    );
    if (!accepted.accepted) {
      throw new DomainError(
        "rate_limited",
        "Position updates are limited to one every five seconds.",
      );
    }
    const { lat, lng } = accepted.position;

    if (activeRequest !== null) {
      this.realtime.emitToRequest(activeRequest, "provider.position", {
        requestId: activeRequest,
        providerId,
        lat,
        lng,
        at: new Date().toISOString(),
      });
    }

    return {
      stored: accepted.position,
      // The precision actually applied is returned, so a client cannot believe it is more precise
      // than the platform stores.
      precisionDecimals: accepted.precisionDecimals,
      broadcastingTo: activeRequest,
    };
  }

  /** Go online or offline. Offline removes the provider from every candidate search immediately. */
  @Patch("me/availability")
  @HttpCode(OK)
  async availability(
    @Body() body: unknown,
    @CurrentCaller() caller: Caller | null,
  ): Promise<unknown> {
    const user = requireCaller(caller);
    const input = parseAvailability(body);
    const providerId = await this.providerIdFor(user.userId, user.role);

    const result = await this.pool.query(
      `UPDATE providers SET is_online = $2 WHERE id = $1 AND status = 'VERIFIED'`,
      [providerId, input.isOnline],
    );
    if ((result.rowCount ?? 0) === 0) {
      // A PENDING, SUSPENDED or BANNED provider cannot go online: dispatch only ever considers
      // VERIFIED providers, and letting the toggle lie would strand a customer's expectation.
      throw new DomainError(
        "provider_not_verified",
        "Only a verified provider may come online (docs/API-DESIGN.md §2).",
      );
    }
    // Going offline forgets the throttle window: the provider's next shift should not begin with a
    // position refused because of a timestamp from the previous one.
    if (!input.isOnline) this.positions.forget(providerId);
    return { providerId, isOnline: input.isOnline };
  }

  /**
   * Move a job the provider holds forward: on the way, arrived, working, done.
   *
   * Why this route exists: without it a request could be accepted and never finished. Every later
   * status (EN_ROUTE → ARRIVED → IN_PROGRESS → DONE) is reachable in the transition table
   * (packages/shared/src/request-state-machine.ts) and from nothing else, so a provider app had no
   * way to walk one — and a customer's timeline stopped at "accepted" forever.
   *
   * Three rules, each enforced here rather than trusted:
   *
   *  - the provider must HOLD the request: an ACCEPTED offer on a request whose status is one of
   *    PROVIDER_HELD_STATUSES. A provider cannot move a job they never won.
   *  - the transition is the shared state machine's: anything illegal throws, and the guarded UPDATE
   *    means two taps (or two devices) cannot double-advance a job.
   *  - the customer is told, on the socket, immediately: the timeline is the live part of the product,
   *    and a status the server holds and never emits is a status the driver does not see.
   *
   * Cancelling from here is the provider's release (ADR-0015 re-dispatch): the job goes back to
   * SEARCHING and a new round is enqueued, so the customer is never stranded by a provider who cannot
   * come. It is NOT the customer's cancellation — that is `POST /v1/requests/:id/cancel`, with its
   * own fee rules.
   */
  @Post("me/jobs/:id/status")
  @HttpCode(OK)
  @RateLimit(JOB_STATUS_PER_MINUTE, 60)
  async jobStatus(
    @Param("id") rawRequestId: string,
    @Body() body: unknown,
    @CurrentCaller() caller: Caller | null,
  ): Promise<unknown> {
    const user = requireCaller(caller);
    const input = parseProviderJobStatus(body);
    // Validated before it reaches the database, so a garbage id is a 400 the client can act on
    // rather than a 22P02 the filter turns into a 500 (AGENTS.md §2.7).
    const requestId = parseRequestId(rawRequestId);
    const providerId = await this.providerIdFor(user.userId, user.role);

    const held = await this.pool.query<{ status: string }>(
      `SELECT r.status
         FROM offers o JOIN service_requests r ON r.id = o.request_id
        WHERE o.provider_id = $1 AND o.request_id = $2 AND o.status = 'ACCEPTED'
          AND r.status = ANY($3::request_status[])`,
      [providerId, requestId, [...PROVIDER_HELD_STATUSES]],
    );
    const current = held.rows[0]?.status;
    if (current === undefined || !isRequestStatus(current)) {
      throw new DomainError(
        "forbidden",
        "this provider does not hold that job: only the provider who accepted it may move it",
      );
    }

    // A provider's cancellation is a release, not a termination: the state machine decides the
    // target, so the "back to SEARCHING" rule is the shared table's rather than this route's.
    const target =
      input.status === "CANCELLED" ? statusAfterProviderCancellation(current) : input.status;

    // ARRIVAL IS THE ONE TRANSITION THE SERVER CHECKS AGAINST THE PHYSICAL WORLD.
    //
    // The app detects arrival within 75 m for 10 s and writes ARRIVED automatically; this validates
    // the stored position against a configurable radius (default 150 m, wider than the client's
    // trigger so GPS noise cannot refuse a real arrival). The manual fallback uses a larger radius
    // and writes an audit row, because "I have arrived" from further away is the one claim a driver
    // could make without evidence.
    if (target === "ARRIVED") {
      await this.assertArrival(requestId, providerId, user.userId, input.manual === true);
    }

    const reason =
      input.reason ?? (input.status === "CANCELLED" ? "provider released the job" : null);

    // A RELEASE CLOSES THE ACCEPTED OFFER IN THE SAME TRANSACTION as the request transition.
    // Leaving it ACCEPTED kept the `offers_one_accepted_per_request` unique index occupied — the
    // next provider could not be accepted and the customer's request died on a 23505 — and kept the
    // releaser authorised for the request room, because socket auth reads that same row (Phase 5
    // review, should-fix). One transaction, so a failed transition leaves the job intact.
    let moved: Awaited<ReturnType<RequestStateMachine["transition"]>>;
    if (input.status === "CANCELLED") {
      const client = await this.pool.connect();
      try {
        await client.query("BEGIN");
        moved = await this.state.transition(
          requestId,
          target,
          { id: user.userId, role: "PROVIDER" },
          { ...(reason === null ? {} : { reason }) },
          client,
        );
        if (!moved.changed) {
          throw new DomainError(
            "conflict",
            `the request moved to "${String(moved.to)}" before this update landed`,
          );
        }
        await client.query(
          `UPDATE offers SET status = 'CANCELLED', responded_at = now()
            WHERE request_id = $1 AND provider_id = $2 AND status = 'ACCEPTED'`,
          [requestId, providerId],
        );
        await client.query("COMMIT");
      } catch (error) {
        await client.query("ROLLBACK").catch(() => undefined);
        throw error;
      } finally {
        client.release();
      }
    } else {
      moved = await this.state.transition(
        requestId,
        target,
        { id: user.userId, role: "PROVIDER" },
        { ...(reason === null ? {} : { reason }) },
      );
    }

    if (!moved.changed) {
      // Another actor moved the request first (the expiry timer, an admin). Reporting the row's
      // current status is the honest answer; a 200 saying DONE for a request that is CANCELLED is
      // the kind of lie a provider acts on.
      throw new DomainError(
        "conflict",
        `the request moved to "${String(moved.to)}" before this update landed`,
      );
    }

    // When the move ends the provider's relationship with the request, drop their sockets from the
    // request room BEFORE the status event. Otherwise the releaser keeps watching and receives the
    // replacement provider's live position — exactly the access the room check exists to prevent
    // (Phase 5 security audit, HIGH).
    if (!PROVIDER_HELD_STATUSES.has(moved.to)) {
      this.realtime.evictUserFromRoom(user.userId, requestId);
    }

    this.realtime.emitToRequest(requestId, "status.changed", {
      requestId,
      to: moved.to,
      at: new Date().toISOString(),
    });

    if (input.status === "CANCELLED") {
      // The round AFTER the ones this request has already spent, so its job id is not one BullMQ
      // is already holding. The confirm round (round 1) is completed and retained for an hour by
      // `removeOnComplete`, and a job keyed "request:1" is silently dropped while that job exists —
      // which would leave the released request in SEARCHING with nobody ever offered.
      const attempts = await this.pool.query<{ dispatch_attempts: number }>(
        "SELECT dispatch_attempts FROM service_requests WHERE id = $1",
        [requestId],
      );
      const spent = attempts.rows[0]?.dispatch_attempts ?? 0;
      await this.queue.enqueueDispatch(dispatchJobFor(requestId, spent + 1));
    }

    return {
      requestId,
      status: moved.to,
      previousStatus: moved.from,
    };
  }

  /**
   * The provider row behind a caller, or a 403 naming the real problem.
   *
   * Delegates to the shared `providerIdFor`, because the earnings history and the staging suggestions
   * ask the same question — and a scope check that drifts between three controllers is an
   * authorization bug. The VERIFIED rule that used to live here lives there now, with the other two
   * answers ("not a provider", "no provider row") that used to be only in this file.
   */
  private async providerIdFor(userId: string, role: string): Promise<string> {
    return providerScopeFor(this.pool, userId, role);
  }

  /**
   * Validate an arrival against the provider's stored position.
   *
   * A missing position is only acceptable through the MANUAL path (a phone that cannot get a fix is
   * exactly the case the fallback exists for), and that path is audited either way.
   */
  private async assertArrival(
    requestId: string,
    providerId: string,
    providerUserId: string,
    manual: boolean,
  ): Promise<void> {
    const result = await this.pool.query<{ meters: number | null }>(
      `SELECT ST_Distance(r.pickup, p.last_position) AS meters
         FROM service_requests r JOIN providers p ON p.id = $2
        WHERE r.id = $1`,
      [requestId, providerId],
    );
    const meters = result.rows[0]?.meters ?? null;
    const limit = manual ? this.env.ARRIVAL_MANUAL_RADIUS_METERS : this.env.ARRIVAL_RADIUS_METERS;

    if (meters === null) {
      if (!manual) {
        throw new DomainError(
          "conflict",
          "a current position is required to confirm arrival; use the manual arrival if GPS is unavailable",
          { reason: "position_unavailable" },
        );
      }
      await this.auditManualArrival(requestId, providerUserId, null, limit);
      return;
    }
    if (meters > limit) {
      throw new DomainError(
        "conflict",
        `the reported position is ${String(Math.round(meters))} m from the pickup; the limit is ${String(limit)} m`,
        { reason: "arrival_too_far", distanceMeters: Math.round(meters), limitMeters: limit },
      );
    }
    if (manual) {
      await this.auditManualArrival(requestId, providerUserId, Math.round(meters), limit);
    }
  }

  /** Append-only record of a manual arrival: who, how far, against which limit. */
  private async auditManualArrival(
    requestId: string,
    providerUserId: string,
    distanceMeters: number | null,
    limitMeters: number,
  ): Promise<void> {
    await this.pool.query(
      `INSERT INTO audit_log (actor_id, actor_role, action, entity_type, entity_id, after)
       VALUES ($1, 'PROVIDER', 'provider.arrival.manual', 'service_request', $2, $3::jsonb)`,
      [providerUserId, requestId, JSON.stringify({ distanceMeters, limitMeters })],
    );
  }
}
