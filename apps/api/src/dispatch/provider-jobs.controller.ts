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
} from "@roadhelp/shared";
import type { DispatchQueuePort, RequestStateMachine } from "@roadhelp/dispatch";
import { dispatchJobFor } from "@roadhelp/dispatch";
import { CurrentCaller, requireCaller } from "../audit/caller.decorator.js";
import type { Caller } from "../audit/audit-log.service.js";
import { PG_POOL } from "../app.tokens.js";
import { RealtimeGateway } from "../realtime/realtime.gateway.js";
import { PositionIngest, reducePrecision } from "../realtime/position.ingest.js";
import {
  parseAvailability,
  parseLocation,
  parseProviderJobStatus,
  parseRequestId,
} from "./request.schemas.js";
import { DISPATCH_QUEUE, REQUEST_STATE_MACHINE } from "./tokens.js";
import { RateLimit, RateLimitGuard } from "./rate-limit.guard.js";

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
  constructor(
    @Inject(PG_POOL) private readonly pool: pg.Pool,
    @Inject(RealtimeGateway) private readonly realtime: RealtimeGateway,
    @Inject(PositionIngest) private readonly positions: PositionIngest,
    @Inject(REQUEST_STATE_MACHINE) private readonly state: RequestStateMachine,
    @Inject(DISPATCH_QUEUE) private readonly queue: DispatchQueuePort,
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
      price_snapshot: unknown;
    }>(
      `SELECT o.id, o.request_id, o.rank, o.expires_at, o.distance_m, o.eta_s, o.status,
              r.problem_type, r.vehicle_class, r.price_snapshot,
              ST_Y(r.pickup::geometry) AS lat, ST_X(r.pickup::geometry) AS lng
         FROM offers o JOIN service_requests r ON r.id = o.request_id
        WHERE o.provider_id = $1 AND o.status = 'OFFERED'
        ORDER BY o.distance_m NULLS LAST, o.rank`,
      [providerId],
    );

    return {
      offers: result.rows.map((row) => ({
        offerId: row.id,
        requestId: row.request_id,
        rank: row.rank,
        expiresAt: row.expires_at,
        distanceMeters: row.distance_m,
        etaSeconds: row.eta_s,
        status: row.status,
        problemType: row.problem_type,
        vehicleClass: row.vehicle_class,
        // The fixed price is shown to the provider too: an offer that hides its price is an offer
        // that gets declined for the wrong reason (ADR-0010).
        price: row.price_snapshot,
        pickup: { lat: Number(row.lat), lng: Number(row.lng) },
      })),
    };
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

    // The throttle the route's own documentation promised: the same per-provider window the socket
    // path uses, so the fallback cannot be the unthrottled path (found by the Phase 2 security audit,
    // which read this handler and found no throttle at all).
    const now = Date.now();
    if (!this.positions.shouldAccept(providerId, now)) {
      throw new DomainError(
        "rate_limited",
        "Position updates are limited to one every five seconds.",
      );
    }

    const reduced = reducePrecision(input, activeRequest !== null);
    const { lat, lng } = reduced;
    this.positions.record(providerId, now);

    await this.pool.query(
      `UPDATE providers SET last_position = ST_SetSRID(ST_MakePoint($2, $3), 4326)::geography,
                            last_position_at = now()
       WHERE id = $1`,
      [providerId, lng, lat],
    );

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
      stored: { lat, lng },
      // The precision actually applied is returned, so a client cannot believe it is more precise
      // than the platform stores.
      precisionDecimals: activeRequest === null ? 3 : 5,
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

    const reason =
      input.reason ?? (input.status === "CANCELLED" ? "provider released the job" : null);
    const moved = await this.state.transition(
      requestId,
      target,
      { id: user.userId, role: "PROVIDER" },
      { ...(reason === null ? {} : { reason }) },
    );

    if (!moved.changed) {
      // Another actor moved the request first (the expiry timer, an admin). Reporting the row's
      // current status is the honest answer; a 200 saying DONE for a request that is CANCELLED is
      // the kind of lie a provider acts on.
      throw new DomainError(
        "conflict",
        `the request moved to "${String(moved.to)}" before this update landed`,
      );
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

  /** The provider row behind a caller, or a 403 naming the real problem. */
  private async providerIdFor(userId: string, role: string): Promise<string> {
    if (role !== "PROVIDER") {
      throw new DomainError("forbidden", "only a PROVIDER may answer an offer");
    }
    const result = await this.pool.query<{ id: string; status: string }>(
      "SELECT id, status FROM providers WHERE user_id = $1",
      [userId],
    );
    const row = result.rows[0];
    if (row === undefined) {
      throw new DomainError("forbidden", "this account is not registered as a provider");
    }
    // A provider who is not VERIFIED does not reach the job surface at all. The acceptance
    // transaction already re-checks this, but the offers route then answered a PENDING provider with
    // the pickup coordinates and the fixed price of every open job, which API-DESIGN §2 says it may
    // not see ("a PENDING provider receives 403 provider_not_verified on every job route"). The
    // availability route already required VERIFIED; every route does now, from one place.
    if (row.status !== "VERIFIED") {
      throw new DomainError(
        "provider_not_verified",
        "this provider has not been verified, so it may not see or answer jobs",
      );
    }
    return row.id;
  }
}
