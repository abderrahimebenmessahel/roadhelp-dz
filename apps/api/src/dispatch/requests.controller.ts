/**
 * The customer's request surface (docs/API-DESIGN.md §3).
 *
 *   POST /v1/requests                 create a request at a fixed, server-computed price
 *   POST /v1/requests/{id}/confirm    confirm it, which is what starts dispatch
 *   GET  /v1/requests/{id}            the authoritative state (what a reconnect re-syncs from)
 *   POST /v1/requests/{id}/cancel    cancel, with the fee the server decides
 *   POST /v1/requests/{id}/rating    rate a finished job, and optionally report a problem
 *   POST /v1/requests/{id}/share     mint a shareable trip link (unguessable, expiring)
 *
 * The three rules this file enforces:
 *
 *  1. **The price is server-side and frozen.** The body carries no price and no distance: the tariff
 *     engine computes it, the snapshot is stored with the request, and dispatch never recomputes it
 *     (ADR-0010). The client never sends a price — not here, not anywhere (AGENTS.md §6).
 *  2. **A retry maps to the same request.** The `Idempotency-Key` header is required, and a second
 *     caller with the same key gets the first caller's request id, never a second dispatch.
 *  3. **A caller acts only on what the database says is theirs.** The ownership check reads the
 *     database, never the path parameter's word for it — and for a provider, "is theirs" means the
 *     ACCEPTED offer they hold, exactly as the socket authoriser decides it: a provider whose offer
 *     was declined or has since expired is a stranger to that request, not a related party.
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
import {
  cancellationFee,
  DomainError,
  type PriceSnapshot,
  type RequestStatus,
} from "@roadhelp/shared";
import { ADMIN_ROLES } from "../realtime/socket-auth.js";
import { RateLimit, RateLimitGuard } from "./rate-limit.guard.js";
import { RequestIdPipe } from "./request-id.pipe.js";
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
  parseCancelReason,
  parseCreateRequest,
  parseRating,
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
const CANCEL_PER_MINUTE = 10;
const RATING_PER_MINUTE = 6;
const SHARE_PER_MINUTE = 6;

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
    @Inject("ENV")
    private readonly env: { readonly CUSTOMER_APP_URL: string },
  ) {}

  /**
   * Where the customer PWA is served, with the trailing slash removed.
   *
   * A share link must resolve in the browser a recipient is holding, so it points at the app — the
   * page that reads the token and fetches the trip — and never at this API, whose answer to
   * `/trips/{token}` would be a JSON body with no way to follow the trip. The strip matters: a
   * configured `https://app.roadhelp.dz/` would otherwise mint a URL with a double slash.
   */
  private get customerAppUrl(): string {
    return this.env.CUSTOMER_APP_URL.replace(/\/+$/, "");
  }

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
  // 200, not Nest's POST default of 201: a confirm creates nothing, it moves a request that already
  // exists from AWAITING_CONFIRMATION to SEARCHING. docs/API-DESIGN.md §3 documents => 200, and a
  // partner building against the contract should get the status the contract names.
  @HttpCode(HttpStatus.OK)
  @RateLimit(CONFIRM_PER_MINUTE, 60)
  async confirm(
    @Param("id", RequestIdPipe) requestId: string,
    @CurrentCaller() caller: Caller | null,
  ): Promise<unknown> {
    const user = requireCaller(caller);
    // Validated before the database, so a garbage id is a 400 the client can act on rather than a
    // 22P02 the filter turns into a 500 (AGENTS.md §2.7).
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

    // The confirmation timestamp is what the cancellation fee rules measure the grace window from
    // (packages/shared/src/tariff.ts). Nothing wrote it before this, so a cancellation after a
    // confirmation reached `cancellationFee`'s "a request in a cancellable searching status must
    // carry its confirmation timestamp" and threw: the rules could not run at all, and the driver
    // was told nothing about what cancelling would cost (docs/API-DESIGN.md §3).
    const stamped = await this.pool.query(
      `UPDATE service_requests SET confirmed_at = now() WHERE id = $1 AND confirmed_at IS NULL`,
      [requestId],
    );
    if ((stamped.rowCount ?? 0) === 0) {
      // A request that just moved to SEARCHING with no timestamp is a defect, not a state to paper
      // over: the fee rules would then throw on every cancellation (AGENTS.md §2.2).
      throw new Error(`the confirmation timestamp for request ${requestId} was not written`);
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
    @Param("id", RequestIdPipe) requestId: string,
    @CurrentCaller() caller: Caller | null,
  ): Promise<unknown> {
    const user = requireCaller(caller);
    // Validated before the database, so a garbage id is a 400 the client can act on rather than a
    // 22P02 the filter turns into a 500 (AGENTS.md §2.7).
    await this.assertCanRead(requestId, user.userId, user.role);

    const result = await this.pool.query<{
      id: string;
      status: RequestStatus;
      problem_type: string;
      vehicle_class: string;
      price_snapshot: unknown;
      agreed_price_minor: number | null;
      agreed_price_source: string | null;
      selected_offer_id: string | null;
      max_budget_minor: number | null;
      created_at: Date;
    }>(
      `SELECT id, status, problem_type, vehicle_class, price_snapshot,
              agreed_price_minor, agreed_price_source, selected_offer_id, max_budget_minor,
              created_at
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
      // The REFERENCE stays the frozen quote; after a selection this is the AGREED price the customer
      // chose (ADR-0017). A tracking screen shows agreed when it exists.
      agreedPrice:
        row.agreed_price_minor === null
          ? null
          : {
              totalMinor: Number(row.agreed_price_minor),
              currency: (row.price_snapshot as { readonly currency?: string }).currency ?? "DZD",
              source: row.agreed_price_source,
              offerId: row.selected_offer_id,
            },
      budgetMinor: row.max_budget_minor,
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
      // The cancellation rules travel WITH the request, so the driver sees what cancelling costs
      // before they tap the button (docs/API-DESIGN.md §3). The client never computes a fee.
      cancellation: await this.cancellationFeeFor(requestId),
    };
  }

  /**
   * Cancel a request.
   *
   * The fee rules are the server's (docs/API-DESIGN.md §3): free inside the grace window, then the
   * tariff's cancel fee. The body carries only the customer's reason; the response carries what the
   * cancellation costs, so the dialog can show it BEFORE the action — and a client that asks twice
   * gets the same answer rather than a second charge.
   */
  @Post(":id/cancel")
  // 200, for the same reason as confirm: a cancellation moves a request, it creates nothing.
  @HttpCode(HttpStatus.OK)
  @RateLimit(CANCEL_PER_MINUTE, 60)
  async cancel(
    @Param("id", RequestIdPipe) requestId: string,
    @Body() body: unknown,
    @CurrentCaller() caller: Caller | null,
  ): Promise<unknown> {
    const user = requireCaller(caller);
    const reason = parseCancelReason(body);
    await this.assertCustomerOwns(requestId, user.userId);

    // What this cancellation COSTS, decided before it happens (docs/API-DESIGN.md §3): the shared
    // fee rules are the server's, and the client shows them rather than inventing its own. A
    // customer who cancels twice gets the same answer both times, because the rule is a function
    // of the request's own timestamp.
    const fee = await this.cancellationFeeFor(requestId);

    // A second cancel is the SAME ANSWER, not an error. The shared state machine refuses a no-op
    // transition on purpose (CANCELLED's legal targets are none), so the route short-circuits it
    // here rather than letting a double tap on a weak connection look like a failure.
    if (fee.status === "CANCELLED") {
      return { id: requestId, status: "CANCELLED", cancellation: fee };
    }

    // The cancellation itself is idempotent: a second cancel finds the request already CANCELLED and
    // the guarded UPDATE matches nothing, which is answered with the same body rather than an error.
    const moved = await this.state.transition(
      requestId,
      "CANCELLED",
      { id: user.userId, role: "CUSTOMER" },
      { reason },
    );
    if (!moved.changed) {
      const already = await this.state.statusOf(requestId);
      return {
        id: requestId,
        status: already,
        cancellation: await this.cancellationFeeFor(requestId),
      };
    }
    return { id: requestId, status: "CANCELLED", cancellation: fee };
  }

  /**
   * The cancellation rules for one request, as the tariff computes them.
   *
   * Read from the tariff in force and the request's own confirmation timestamp, so the number a
   * customer is shown before tapping "cancel" is the number the platform would charge.
   */
  private async cancellationFeeFor(requestId: string): Promise<{
    readonly status: string;
    readonly policy: string;
    readonly feeMinor: number;
    readonly currency: string;
    readonly labelKey: string;
  }> {
    const row = await this.pool.query<{
      status: string;
      confirmed_at: Date | null;
    }>("SELECT status, confirmed_at FROM service_requests WHERE id = $1", [requestId]);
    const found = row.rows[0];
    if (found === undefined) {
      throw new DomainError("not_found", "no such request");
    }
    const tariff = await this.tariffs.activeTariff();
    const decision = cancellationFee(
      tariff,
      found.status,
      found.confirmed_at === null
        ? null
        : Math.max(0, (Date.now() - found.confirmed_at.getTime()) / 1000),
    );
    return {
      status: found.status,
      policy: decision.policy,
      feeMinor: decision.fee.amountMinor,
      currency: decision.fee.currency,
      labelKey: decision.labelKey,
    };
  }

  /**
   * Rate a finished job, and optionally report a problem with it.
   *
   * The rating is what the trust-and-safety pipeline reads (Phase 5); the report is what a dispute
   * starts from. Both are the customer's own words, validated at the boundary and stored, never
   * re-derived from anything.
   */
  @Post(":id/rating")
  @RateLimit(RATING_PER_MINUTE, 60)
  async rate(
    @Param("id", RequestIdPipe) requestId: string,
    @Body() body: unknown,
    @CurrentCaller() caller: Caller | null,
  ): Promise<unknown> {
    const user = requireCaller(caller);
    // Validated before the database, so a garbage id is a 400 the client can act on rather than a
    // 22P02 the filter turns into a 500 (AGENTS.md §2.7).
    const rating = parseRating(body);
    await this.assertCustomerOwns(requestId, user.userId);

    // A rating is a statement about a job that HAPPENED. Storing one for a request that is still
    // searching (or that the customer cancelled before any provider was found) would put an opinion
    // about a service that was never delivered into the trust pipeline that reads it — so it fails
    // closed rather than letting a client rate anything it can name.
    const status = await this.state.statusOf(requestId);
    if (status === null) {
      throw new DomainError("not_found", "no such request");
    }
    if (status !== "DONE" && status !== "DISPUTED") {
      throw new DomainError(
        "conflict",
        `a request in status "${status}" cannot be rated: only a finished job can ` +
          `(docs/API-DESIGN.md §3)`,
      );
    }

    const stored = await this.pool.query(
      `INSERT INTO request_ratings (request_id, customer_id, stars, report)
       VALUES ($1, $2, $3, $4)
       ON CONFLICT (request_id) DO UPDATE SET stars = EXCLUDED.stars, report = EXCLUDED.report
       RETURNING id`,
      [requestId, user.userId, rating.stars, rating.report],
    );
    if (stored.rows[0] === undefined) {
      throw new Error("the rating insert reported no row");
    }
    return { id: requestId, rated: true };
  }

  /**
   * A shareable link for a trip (docs/API-DESIGN.md §5).
   *
   * The token is minted server-side, so it is unguessable and expiring: the shared page shows only
   * what a recipient may see — the provider's name, the vehicle class and a coarse position, never a
   * phone number or an exact address.
   */
  @Post(":id/share")
  @RateLimit(SHARE_PER_MINUTE, 60)
  async share(
    @Param("id", RequestIdPipe) requestId: string,
    @CurrentCaller() caller: Caller | null,
  ): Promise<unknown> {
    const user = requireCaller(caller);
    // Validated before the database, so a garbage id is a 400 rather than a 500 (AGENTS.md §2.7).
    await this.assertCustomerOwns(requestId, user.userId);

    const minted = await this.pool.query<{ token: string }>(
      `INSERT INTO trip_share_tokens (request_id, token, expires_at)
       VALUES ($1, encode(gen_random_bytes(16), 'hex'), now() + interval '4 hours')
       ON CONFLICT (request_id) DO UPDATE SET expires_at = now() + interval '4 hours'
       RETURNING token`,
      [requestId],
    );
    const token = minted.rows[0]?.token;
    if (token === undefined) {
      throw new Error("the share-token upsert reported no row");
    }
    return { url: `${this.customerAppUrl}/trips/${token}` };
  }

  /**
   * The server-side price: a road distance for a tow, and a flat service call otherwise.
   *
   * The distance comes from OSRM through the routing port, so a price is never computed from a
   * straight-line guess (ADR-0011). A routing failure propagates: the customer is told the price
   * could not be computed instead of being shown a number that is quietly wrong.
   */
  private async price(input: CreateRequestInput): Promise<PriceSnapshot> {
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
    const result = quote.result;
    return {
      totalMinor: quote.total.amountMinor,
      currency: quote.total.currency,
      distanceMeters,
      capApplied: result.capApplied,
      // The breakdown the engine already computed, frozen with the total. No second calculation and
      // no pricing change: it makes "base + km × trip km + surcharges, capped" explainable later.
      breakdown: {
        baseFareMinor: result.baseFareMinor,
        distanceFareMinor: result.distanceFareMinor,
        billableKm: result.billableKm,
        vehicleMultiplierBp: result.vehicleMultiplierBp,
        subtotalMinor: result.subtotalMinor,
        surcharges: result.surcharges.map((surcharge) => ({
          code: surcharge.code,
          amountMinor: surcharge.amountMinor,
          rateBp: surcharge.rateBp,
          labelKey: surcharge.labelKey,
        })),
        minFareApplied: result.minFareApplied,
        tariffVersion: result.tariffVersion,
      },
    };
  }

  /** The request row itself: created as DRAFT, walked to AWAITING_CONFIRMATION, one transaction. */
  private async createRequestRow(
    customerId: string,
    input: CreateRequestInput,
    key: string,
    priced: PriceSnapshot,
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
           -- The enum cast below is not decoration: destination_type is a PostgreSQL enum
           -- (migration 009), and a bare string parameter is a text the server refuses to coerce.
           -- That failed loudly the first time a fresh database created a request, which is exactly
           -- what should happen -- but it should not have taken a fresh database to notice.
           CASE WHEN $8::float8 IS NULL THEN 'NONE' ELSE 'CUSTOM_PIN' END::destination_type,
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
          // The WHOLE quote the engine returned, not a three-field summary: rebuilding the object
          // here silently dropped `breakdown` and `capApplied`, so every request had a frozen price
          // the provider card could not explain. The POST response carried the full object, which is
          // why the endpoint test passed while the database did not.
          JSON.stringify({
            ...priced,
            distanceMeters: Math.round(priced.distanceMeters),
          }),
          wilayaFor(input.pickup.lat, input.pickup.lng),
        ],
      );
      const row = inserted.rows[0];
      if (row === undefined) throw new Error("the request insert reported no row");
      // The timeline's first row, in the SAME transaction as the request itself: a request whose
      // history begins at its first transition has nothing to point at in a dispute, which is the
      // one moment the customer most needs it. `recordCreation` existed and was tested; no route
      // ever called it, so every request's timeline started empty.
      await this.state.recordCreation(row.id, customerId, client);

      // Walked to AWAITING_CONFIRMATION in the same transaction, because the price is ALREADY known
      // (AGENTS.md §6: the customer sees the number before anything is dispatched). This is the walk
      // the method's own documentation described and its code never performed, so every confirm —
      // the only route that moves a request into SEARCHING — was answered 409 "illegal transition
      // DRAFT -> SEARCHING" and no request was ever dispatched.
      await this.state.transition(
        row.id,
        "PENDING_PRICING",
        { id: customerId, role: "CUSTOMER" },
        { reason: "the price was computed with the request", from: "DRAFT" },
        client,
      );
      await this.state.transition(
        row.id,
        "AWAITING_CONFIRMATION",
        { id: customerId, role: "CUSTOMER" },
        { reason: "the fixed price is ready for the customer to confirm", from: "PENDING_PRICING" },
        client,
      );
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
                        WHERE o.request_id = r.id AND p.user_id = $2 AND o.status = 'ACCEPTED')
          )`,
      [requestId, userId],
    );
    if (Number(result.rows[0]?.n ?? 0) === 0) {
      throw new DomainError("forbidden", "this request belongs to another account");
    }
  }
}
