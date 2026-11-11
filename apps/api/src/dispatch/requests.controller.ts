/**
 * The customer's request surface (docs/API-DESIGN.md §3).
 *
 *   POST /v1/requests               create a request at a fixed, server-computed price
 *   POST /v1/requests/{id}/confirm  confirm it, which is what starts dispatch
 *   GET  /v1/requests/{id}          the authoritative state (what a reconnect re-syncs from)
 *
 * The three rules this file enforces:
 *
 *  1. **The price is server-side and frozen.** The body carries no price and no distance: the tariff
 *     engine computes it, the snapshot is stored with the request, and dispatch never recomputes it
 *     (ADR-0010). The client never sends a price — not here, not anywhere (AGENTS.md §6).
 *  2. **A retry maps to the same request.** The `Idempotency-Key` header is required, and a second
 *     caller with the same key gets the first caller's request id, never a second dispatch.
 *  3. **A customer acts only on their own request.** The ownership check reads the database, never
 *     the path parameter's word for it.
 */

import {
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  HttpStatus,
  Inject,
  Param,
  Post,
  UseGuards,
} from "@nestjs/common";
import pg from "pg";
import { DomainError, type RequestStatus } from "@roadhelp/shared";
import { ADMIN_ROLES } from "../realtime/socket-auth.js";
import { RateLimit, RateLimitGuard } from "./rate-limit.guard.js";
import {
  IdempotencyService,
  RequestStateMachine,
  dispatchJobFor,
  type DispatchQueuePort,
  type RoutingPort,
} from "@roadhelp/dispatch";
import { CurrentCaller, requireCaller } from "../audit/caller.decorator.js";
import type { Caller } from "../audit/audit-log.service.js";
import { PG_POOL } from "../app.tokens.js";
import { ROUTING_PORT } from "../routing/tokens.js";
import { TARIFF_SERVICE } from "../tariff/tokens.js";
import type { TariffService } from "../tariff/tariff.service.js";
import { DISPATCH_QUEUE, IDEMPOTENCY_SERVICE, REQUEST_STATE_MACHINE } from "./tokens.js";
import {
  idempotencyKeyFrom,
  parseCreateRequest,
  wilayaFor,
  type CreateRequestInput,
} from "./request.schemas.js";

const CREATED = HttpStatus.CREATED;

/**
 * The request surface's budgets, chosen per route because the routes cost different amounts:
 * creating a request performs an OSRM call, confirming one enqueues a job, reading one is cheap.
 * The numbers are the deployment's `RATE_LIMIT_GLOBAL_RPM` order of magnitude, per CALLER rather than
 * per IP — Algeria's CGNAT means an IP budget would throttle strangers and never the abusive client.
 */
const CREATE_PER_MINUTE = 10;
const CONFIRM_PER_MINUTE = 20;
const READ_PER_MINUTE = 120;

@Controller("requests")
@UseGuards(RateLimitGuard)
export class RequestsController {
  constructor(
    @Inject(IDEMPOTENCY_SERVICE) private readonly idempotency: IdempotencyService,
    @Inject(REQUEST_STATE_MACHINE) private readonly state: RequestStateMachine,
    @Inject(DISPATCH_QUEUE) private readonly queue: DispatchQueuePort,
    @Inject(TARIFF_SERVICE) private readonly tariffs: TariffService,
    @Inject(ROUTING_PORT) private readonly routing: RoutingPort,
    @Inject(PG_POOL) private readonly pool: pg.Pool,
  ) {}

  /**
   * Create a request at a fixed price.
   *
   * The row starts as DRAFT and is walked to AWAITING_CONFIRMATION by the same call, because the price
   * is already known: the customer sees the number BEFORE anything is dispatched (AGENTS.md §6), and
   * a request that could be confirmed before it was priced would be a quote invented at the wrong
   * moment.
   */
  @Post()
  @HttpCode(CREATED)
  @RateLimit(CREATE_PER_MINUTE, 60)
  async create(
    @Body() body: unknown,
    @Headers() headers: Record<string, unknown>,
    @CurrentCaller() caller: Caller | null,
  ): Promise<unknown> {
    const user = requireCaller(caller);
    if (user.role !== "CUSTOMER") {
      // Only a customer can be stranded. A provider, an admin or a partner reaching this route is a
      // client bug, and it fails closed rather than creating a request on someone's behalf.
      throw new DomainError("forbidden", "only a CUSTOMER may create a request");
    }
    const input = parseCreateRequest(body);
    const key = idempotencyKeyFrom(headers);

    const priced = await this.price(input);
    const outcome = await this.idempotency.runOnce(
      key,
      () => this.createRequestRow(user.userId, input, key, priced),
      user.userId,
    );

    // A replay answers from the ROW, not from what the first call did: the customer may have
    // confirmed it (or cancelled it) between the two attempts, and telling them "awaiting
    // confirmation" for a request that is already searching is a lie they would act on.
    const requestId = outcome.value;
    if (requestId === null) {
      // The body reported no row, which is a bug rather than a race: refusing is the honest answer.
      throw new DomainError("not_found", "no such request");
    }
    const status: RequestStatus | null = await this.state.statusOf(requestId);
    if (status === null) {
      // The row the key points at is gone: a replay that names nothing is a bug, not a race.
      throw new DomainError("not_found", "no such request");
    }

    return {
      id: requestId,
      status,
      // `replayed` lets the client show "this request already exists" instead of pretending a new
      // one was made — the honest answer to a retry whose first attempt actually landed.
      replayed: !outcome.created,
      price: priced,
    };
  }

  /** Confirm the quote: the request starts searching, and one dispatch round is enqueued. */
  @Post(":id/confirm")
  @RateLimit(CONFIRM_PER_MINUTE, 60)
  async confirm(
    @Param("id") requestId: string,
    @CurrentCaller() caller: Caller | null,
  ): Promise<unknown> {
    const user = requireCaller(caller);
    await this.assertCustomerOwns(requestId, user.userId);

    // AWAITING_CONFIRMATION -> SEARCHING is the only legal confirmation transition, and the guarded
    // UPDATE is what makes a double confirm (a double tap on a weak connection) a no-op.
    const moved = await this.state.transition(
      requestId,
      "SEARCHING",
      { id: user.userId, role: "CUSTOMER" },
      { reason: "customer confirmed the fixed price" },
    );
    if (!moved.changed) {
      return { id: requestId, status: await this.state.statusOf(requestId), dispatchQueued: false };
    }

    await this.queue.enqueueDispatch(dispatchJobFor(requestId, 1));
    return { id: requestId, status: "SEARCHING", dispatchQueued: true };
  }

  /**
   * The authoritative state of one request.
   *
   * This is what a client re-syncs from after a socket reconnect, because a socket delivers "at most
   * once" (docs/ARCHITECTURE.md §Realtime): the stream can miss an event, and the database cannot.
   */
  @Get(":id")
  @RateLimit(READ_PER_MINUTE, 60)
  async read(
    @Param("id") requestId: string,
    @CurrentCaller() caller: Caller | null,
  ): Promise<unknown> {
    const user = requireCaller(caller);
    await this.assertCanRead(requestId, user.userId, user.role);

    const result = await this.pool.query<{
      id: string;
      status: RequestStatus;
      problem_type: string;
      vehicle_class: string;
      price_snapshot: unknown;
      created_at: Date;
    }>(
      `SELECT id, status, problem_type, vehicle_class, price_snapshot, created_at
         FROM service_requests WHERE id = $1`,
      [requestId],
    );
    const row = result.rows[0];
    if (row === undefined) {
      throw new DomainError("not_found", "no such request");
    }

    // Who the caller is decides what the offer list may contain. A provider chasing this job is not
    // told the identities, ranks and ETAs of the providers competing with them: dispatch's own
    // ranking is not public information, and a competitor's name in the same response is a leak the
    // audit caught (F6).
    const maySeeNames = user.role === "CUSTOMER" || ADMIN_ROLES.has(user.role);
    const offers = await this.pool.query<{
      id: string;
      status: string;
      rank: number;
      eta_s: number | null;
      is_mine: boolean;
      legal_name: string;
    }>(
      `SELECT o.id, o.status, o.rank, o.eta_s, p.legal_name,
              (p.user_id = $2) AS is_mine
         FROM offers o JOIN providers p ON p.id = o.provider_id
        WHERE o.request_id = $1 ORDER BY o.rank`,
      [requestId, user.userId],
    );

    return {
      id: row.id,
      status: row.status,
      problemType: row.problem_type,
      vehicleClass: row.vehicle_class,
      price: row.price_snapshot,
      createdAt: row.created_at,
      offers: offers.rows.map((offer) => ({
        id: offer.id,
        // A provider's own offer is theirs; the others are anonymous, and only the customer and an
        // administrator learn whose they were.
        rank: offer.is_mine ? offer.rank : null,
        status: offer.status,
        etaSeconds: offer.eta_s,
        providerName: maySeeNames ? offer.legal_name : null,
      })),
      timeline: await this.state.timeline(requestId),
    };
  }

  /**
   * The server-side price: a road distance for a tow, and a flat service call otherwise.
   *
   * The distance comes from OSRM through the routing port, so a price is never computed from a
   * straight-line guess (ADR-0011). A routing failure propagates: the customer is told the price
   * could not be computed instead of being shown a number that is quietly wrong.
   */
  private async price(input: CreateRequestInput): Promise<{
    readonly totalMinor: number;
    readonly currency: string;
    readonly distanceMeters: number;
    readonly capApplied: boolean;
  }> {
    const distanceMeters =
      input.destination === undefined
        ? 0
        : (
            await this.routing.route({
              from: input.pickup,
              to: input.destination,
            })
          ).distanceMeters;
    const quote = await this.tariffs.compute({ distanceMeters, vehicleClass: input.vehicleClass });
    return {
      totalMinor: quote.total.amountMinor,
      currency: quote.total.currency,
      distanceMeters,
      capApplied: quote.result.capApplied,
    };
  }

  /** The request row itself: created as DRAFT, walked to AWAITING_CONFIRMATION, one transaction. */
  private async createRequestRow(
    customerId: string,
    input: CreateRequestInput,
    key: string,
    priced: {
      readonly totalMinor: number;
      readonly currency: string;
      readonly distanceMeters: number;
    },
  ): Promise<string> {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      const inserted = await client.query<{ id: string }>(
        `WITH tariff AS (SELECT id FROM tariffs ORDER BY version LIMIT 1)
         INSERT INTO service_requests (
           request_key, customer_id, problem_type, vehicle_class, pickup, pickup_manual,
           destination, destination_type, distance_m, status, price_snapshot, tariff_version_id, wilaya
         ) VALUES ($1, $2, $3, $4,
           ST_SetSRID(ST_MakePoint($5, $6), 4326)::geography,
           $7,
           CASE WHEN $8::float8 IS NULL THEN NULL
                ELSE ST_SetSRID(ST_MakePoint($8, $9), 4326)::geography END,
           CASE WHEN $8::float8 IS NULL THEN 'NONE' ELSE 'CUSTOM_PIN' END,
           $10, 'DRAFT', $11, (SELECT id FROM tariff), $12)
         RETURNING id`,
        [
          key,
          customerId,
          input.problemType,
          input.vehicleClass,
          input.pickup.lng,
          input.pickup.lat,
          input.pickupManual,
          input.destination?.lng ?? null,
          input.destination?.lat ?? null,
          Math.round(priced.distanceMeters),
          JSON.stringify({
            totalMinor: priced.totalMinor,
            currency: priced.currency,
            distanceMeters: Math.round(priced.distanceMeters),
          }),
          wilayaFor(input.pickup.lat, input.pickup.lng),
        ],
      );
      const row = inserted.rows[0];
      if (row === undefined) throw new Error("the request insert reported no row");
      await client.query("COMMIT");
      return row.id;
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }

  /** A customer may only act on their own request. The check reads the row, never the path. */
  private async assertCustomerOwns(requestId: string, userId: string): Promise<void> {
    const result = await this.pool.query<{ customer_id: string }>(
      "SELECT customer_id FROM service_requests WHERE id = $1",
      [requestId],
    );
    if ((result.rows[0]?.customer_id ?? null) !== userId) {
      throw new DomainError("forbidden", "this request belongs to another account");
    }
  }

  /** The customer, a provider holding an offer on it, and an administrator may read a request. */
  private async assertCanRead(requestId: string, userId: string, role: string): Promise<void> {
    // The shared admin set, not a string comparison: `role === "ADMIN"` denied a SUPER_ADMIN on its
    // own route while the socket surface let it in (found by the Phase 2 security audit).
    if (ADMIN_ROLES.has(role)) return;
    const result = await this.pool.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM service_requests r
        WHERE r.id = $1
          AND (
            r.customer_id = $2
            OR EXISTS (SELECT 1 FROM offers o JOIN providers p ON p.id = o.provider_id
                        WHERE o.request_id = r.id AND p.user_id = $2)
          )`,
      [requestId, userId],
    );
    if (Number(result.rows[0]?.n ?? 0) === 0) {
      throw new DomainError("forbidden", "this request belongs to another account");
    }
  }
}
