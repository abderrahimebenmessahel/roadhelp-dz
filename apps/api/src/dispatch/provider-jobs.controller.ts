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
  Patch,
  Post,
  UseGuards,
} from "@nestjs/common";
import pg from "pg";
import { DomainError, PROVIDER_HELD_STATUSES } from "@roadhelp/shared";
import { CurrentCaller, requireCaller } from "../audit/caller.decorator.js";
import type { Caller } from "../audit/audit-log.service.js";
import { PG_POOL } from "../app.tokens.js";
import { RealtimeGateway } from "../realtime/realtime.gateway.js";
import { PositionIngest, reducePrecision } from "../realtime/position.ingest.js";
import { parseAvailability, parseLocation } from "./request.schemas.js";
import { RateLimit, RateLimitGuard } from "./rate-limit.guard.js";

const OK = HttpStatus.OK;

/**
 * The location route is the one a provider app polls: its budget is per MINUTE (120 = two a second),
 * and the route's own five-second throttle is the tighter of the two. Both are needed — the guard
 * bounds a client that ignores the throttle, and the throttle bounds the write rate inside the
 * budget (found by the Phase 2 security audit: neither existed on this route).
 */
const LOCATION_PER_MINUTE = 120;

@Controller("providers")
@UseGuards(RateLimitGuard)
export class ProviderJobsController {
  constructor(
    @Inject(PG_POOL) private readonly pool: pg.Pool,
    @Inject(RealtimeGateway) private readonly realtime: RealtimeGateway,
    @Inject(PositionIngest) private readonly positions: PositionIngest,
  ) {}

  /** The open offers this provider must answer, nearest first. */
  @Get("me/offers")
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
        WHERE o.provider_id = $1 AND o.status = 'ACCEPTED' AND r.status = ANY($2::text[])`,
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
    return row.id;
  }
}
