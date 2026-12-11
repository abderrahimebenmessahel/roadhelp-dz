/**
 * The provider's route geometry: the offer preview and the in-app navigation.
 *
 * WHY THIS EXISTS (KL-52): the job screen used to draw a straight connector because the routing port
 * only returned distance and duration (`overview=false`). Navigation needs the road, and an offer
 * preview needs to show what accepting would mean. This controller asks OSRM through the same
 * `RoutingPort` dispatch uses (no second client, no second cache policy) and returns geometry plus
 * manoeuvres.
 *
 * TWO PRIVACY LEVELS, and the boundary is acceptance:
 *
 *  - an OFFER (`GET /providers/me/offers/{id}/route`) is coarsened to three decimals (~110 m) before
 *    the request is computed and returned. A provider deciding whether to accept does not need the
 *    customer's doorway (docs/SECURITY.md §5). The route is approximate for the same reason;
 *  - a HELD JOB (`GET /providers/me/jobs/{id}/route`) is exact, because the provider is driving to
 *    that door and has the job. The authorisation is the same ACCEPTED-offer proof the status route
 *    uses; a provider who does not hold the job is refused, not told the request exists.
 *
 * Both routes are provider-only, rate-limited, and fail loudly when OSRM is down: a straight-line
 * "route" underneath a navigation banner would be a lie the driver acts on.
 */

import { Controller, Get, Inject, Param, Query, UseGuards } from "@nestjs/common";
import pg from "pg";
import { z } from "zod";
import { DomainError, ValidationError, type GeoPoint } from "@roadhelp/shared";
import type { RouteDetail, RoutingPort } from "@roadhelp/dispatch";
import { CurrentCaller, requireCaller } from "../audit/caller.decorator.js";
import type { Caller } from "../audit/audit-log.service.js";
import { PG_POOL } from "../app.tokens.js";
import { ROUTING_PORT } from "../routing/tokens.js";
import { RateLimit, RateLimitGuard } from "../dispatch/rate-limit.guard.js";
import { providerIdFor } from "../dispatch/provider-scope.js";
import { parseRequestId } from "../dispatch/request.schemas.js";
import { coarsen } from "../dispatch/coords.js";

/** Navigation re-routes are throttled client-side too; this is the server's own ceiling. */
const ROUTE_PER_MINUTE = 60;

const Coordinate = z.coerce.number();
const QuerySchema = z
  .object({
    fromLat: Coordinate.min(-90).max(90).optional(),
    fromLng: Coordinate.min(-180).max(180).optional(),
    leg: z.enum(["toPickup", "toDestination"]).optional(),
  })
  .refine(
    (value) =>
      (value.fromLat === undefined && value.fromLng === undefined) ||
      (value.fromLat !== undefined && value.fromLng !== undefined),
    { message: "fromLat and fromLng must be given together" },
  );

interface RouteRow {
  readonly offer_status: string;
  readonly expires_at: Date;
  readonly request_id: string;
  readonly request_status: string;
  readonly lat: number;
  readonly lng: number;
  readonly destination_lat: number | null;
  readonly destination_lng: number | null;
  readonly provider_lat: number | null;
  readonly provider_lng: number | null;
  readonly price_snapshot: unknown;
}

interface HeldRow {
  readonly status: string;
  readonly lat: number;
  readonly lng: number;
  readonly destination_lat: number | null;
  readonly destination_lng: number | null;
  readonly provider_lat: number | null;
  readonly provider_lng: number | null;
}

function point(lat: number | null, lng: number | null): GeoPoint | null {
  return lat === null || lng === null ? null : { lat: Number(lat), lng: Number(lng) };
}

@Controller("providers")
@UseGuards(RateLimitGuard)
export class ProviderRoutesController {
  constructor(
    @Inject(PG_POOL) private readonly pool: pg.Pool,
    @Inject(ROUTING_PORT) private readonly routing: RoutingPort,
  ) {}

  /**
   * Both legs of an incoming offer: driver → pickup, pickup → destination.
   *
   * Coarsened unless the provider already accepted. An OSRM failure is a 503, never a straight line.
   */
  @Get("me/offers/:offerId/route")
  @RateLimit(ROUTE_PER_MINUTE, 60)
  async offerRoute(
    @Param("offerId") rawOfferId: string,
    @CurrentCaller() caller: Caller | null,
  ): Promise<unknown> {
    const user = requireCaller(caller);
    const offerId = parseRequestId(rawOfferId);
    const providerId = await providerIdFor(this.pool, user.userId, user.role);

    const result = await this.pool.query<RouteRow>(
      `SELECT o.status::text AS offer_status, o.expires_at,
              r.id AS request_id, r.status::text AS request_status, r.price_snapshot,
              ST_Y(r.pickup::geometry) AS lat, ST_X(r.pickup::geometry) AS lng,
              ST_Y(r.destination::geometry) AS destination_lat,
              ST_X(r.destination::geometry) AS destination_lng,
              ST_Y(p.last_position::geometry) AS provider_lat,
              ST_X(p.last_position::geometry) AS provider_lng
         FROM offers o
         JOIN service_requests r ON r.id = o.request_id
         JOIN providers p ON p.id = o.provider_id
        WHERE o.id = $1 AND o.provider_id = $2`,
      [offerId, providerId],
    );
    const row = result.rows[0];
    if (row === undefined || (row.offer_status !== "OFFERED" && row.offer_status !== "ACCEPTED")) {
      throw new DomainError("forbidden", "this offer is not available to this provider any more");
    }

    const accepted = row.offer_status === "ACCEPTED";
    const pickup = accepted
      ? { lat: Number(row.lat), lng: Number(row.lng) }
      : coarsen({ lat: Number(row.lat), lng: Number(row.lng) });
    const destination =
      row.destination_lat === null
        ? null
        : accepted
          ? { lat: Number(row.destination_lat), lng: Number(row.destination_lng) }
          : coarsen({ lat: Number(row.destination_lat), lng: Number(row.destination_lng) });
    const provider = point(row.provider_lat, row.provider_lng);

    return {
      offerId,
      coarsened: !accepted,
      pickup,
      destination,
      legs: {
        toPickup: provider === null ? null : await this.detailed(provider, pickup),
        toDestination: destination === null ? null : await this.detailed(pickup, destination),
      },
      price: row.price_snapshot,
      expiresAt: row.expires_at,
    };
  }

  /**
   * The leg the driver is on now, from their live position (or their last stored position).
   *
   * Exact coordinates, held-job authorisation, and the same 409-style refusal for anyone else.
   */
  @Get("me/jobs/:id/route")
  @RateLimit(ROUTE_PER_MINUTE, 60)
  async jobRoute(
    @Param("id") rawRequestId: string,
    @Query() rawQuery: unknown,
    @CurrentCaller() caller: Caller | null,
  ): Promise<unknown> {
    const user = requireCaller(caller);
    const requestId = parseRequestId(rawRequestId);
    const providerId = await providerIdFor(this.pool, user.userId, user.role);
    const parsed = QuerySchema.safeParse(rawQuery);
    if (!parsed.success) {
      throw new ValidationError(
        parsed.error.issues
          .map((issue) => `${issue.path.join(".") || "<root>"}: ${issue.message}`)
          .join("; "),
      );
    }

    const result = await this.pool.query<HeldRow>(
      `SELECT r.status::text AS status,
              ST_Y(r.pickup::geometry) AS lat, ST_X(r.pickup::geometry) AS lng,
              ST_Y(r.destination::geometry) AS destination_lat,
              ST_X(r.destination::geometry) AS destination_lng,
              ST_Y(p.last_position::geometry) AS provider_lat,
              ST_X(p.last_position::geometry) AS provider_lng
         FROM offers o
         JOIN service_requests r ON r.id = o.request_id
         JOIN providers p ON p.id = o.provider_id
        WHERE o.provider_id = $1 AND o.request_id = $2 AND o.status = 'ACCEPTED'
          AND r.status = ANY($3::request_status[])`,
      [providerId, requestId, ["ACCEPTED", "EN_ROUTE", "ARRIVED", "LOADING", "IN_PROGRESS"]],
    );
    const row = result.rows[0];
    if (row === undefined) {
      throw new DomainError(
        "forbidden",
        "this provider does not hold that job: only the provider who accepted it may read its route",
      );
    }

    const pickup = { lat: Number(row.lat), lng: Number(row.lng) };
    const destination = point(row.destination_lat, row.destination_lng);
    const from =
      parsed.data.fromLat !== undefined && parsed.data.fromLng !== undefined
        ? { lat: parsed.data.fromLat, lng: parsed.data.fromLng }
        : point(row.provider_lat, row.provider_lng);
    if (from === null) {
      throw new DomainError(
        "conflict",
        "no current position is known: send fromLat/fromLng or report a position first",
      );
    }

    const leg =
      parsed.data.leg ??
      (row.status === "LOADING" || row.status === "IN_PROGRESS" ? "toDestination" : "toPickup");
    if (leg === "toDestination" && destination === null) {
      throw new ValidationError("this service has no destination to navigate to");
    }
    const to = leg === "toPickup" ? pickup : (destination as GeoPoint);
    const detail = await this.detailed(from, to);

    return {
      requestId,
      leg,
      from,
      to,
      distanceMeters: detail.distanceMeters,
      durationSeconds: detail.durationSeconds,
      geometry: detail.geometry,
      steps: detail.steps,
      source: detail.source,
    };
  }

  /** Ask OSRM, translating its absence into the documented 503 instead of a fake route. */
  private async detailed(from: GeoPoint, to: GeoPoint): Promise<RouteDetail> {
    try {
      return await this.routing.routeDetailed({ from, to });
    } catch {
      throw new DomainError(
        "integration_unavailable",
        "routing is unavailable at the moment; navigation cannot be drawn",
      );
    }
  }
}
