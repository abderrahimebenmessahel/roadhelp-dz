/**
 * The public trip page's data (docs/API-DESIGN.md §5).
 *
 *   GET /v1/trips/{shareToken}/live
 *
 * A recipient of a shared link has no account and no token: this is the ONLY route in the API that
 * answers an unauthenticated caller with data about a specific request. Three things follow from
 * that, and all three are enforced here rather than promised:
 *
 *  1. THE TOKEN IS THE ONLY KEY. It is 16 random bytes, expiring in four hours, and minted by the
 *     server (`POST /requests/{id}/share`). There is no other way in: no request id, no customer id
 *     and no provider id reachable from the path, and nothing enumerable — an unknown token and an
 *     expired token answer IDENTICALLY, so a caller cannot tell the two apart (the difference is
 *     exactly what a token-walking script would use).
 *  2. THE PAYLOAD IS MINIMAL. Name, ETA, vehicle class and a coarse position — never a phone number,
 *     never an exact address, never the customer's identity, never the price. The recipient is a
 *     family member holding a link, not a customer.
 *  3. IT IS RATE-LIMITED PER ADDRESS, because it is public: a recipient who refreshes is a reader,
 *     and a scraper walking tokens is not. It is also the only public route that reaches the routing
 *     engine, which is why its budget is the tightest of any read here.
 */

import { Controller, Get, Inject, Param, UseGuards } from "@nestjs/common";
import pg from "pg";
import { z } from "zod";
import { DomainError, PROVIDER_HELD_STATUSES } from "@roadhelp/shared";
import type { RoutingPort } from "@roadhelp/dispatch";
import { Public } from "../auth/auth.guard.js";
import { PG_POOL } from "../app.tokens.js";
import { ROUTING_PORT } from "../routing/tokens.js";
import { RateLimit, RateLimitGuard } from "../dispatch/rate-limit.guard.js";
import { reducePrecision } from "../realtime/position.ingest.js";

/** The shareToken is 16 random bytes, hex-encoded. Anything else is a typo, not a token. */
const ShareTokenSchema = z
  .string()
  .regex(/^[0-9a-f]{32}$/, "a share token is 32 hex characters; this is not one");

/**
 * A recipient's refresh budget.
 *
 * Sixty a minute per address is a page that reloads every four seconds — more than a person reads,
 * and less than a scraper can use to walk a token space at any speed that matters.
 */
const TRIP_READS_PER_MINUTE = 60;

/** What the recipient's page is allowed to know, and nothing else. */
interface TripRow {
  status: string;
  pickup_lat: number;
  pickup_lng: number;
  legal_name: string | null;
  provider_class: string | null;
  position_lat: number | null;
  position_lng: number | null;
}

/**
 * One row: the trip, the accepted provider, and the two positions.
 *
 * The accepted offer is joined ONLY while the request is in a status a provider holds. A request
 * that ended (DONE, CANCELLED) or was released keeps its last ACCEPTED offer row for the audit trail
 * — migration 007 does not delete it — and joining that row unconditionally would show the
 * recipient a provider's name and last known position for a trip that is over. The held-status
 * vocabulary is `PROVIDER_HELD_STATUSES`, passed in so the SQL cannot drift from the state machine.
 *
 * `::geometry` is required on both `geography` columns: PostGIS's `ST_X`/`ST_Y` take a `geometry`, so
 * the cast is part of the query rather than a preference.
 */
const TRIP_SQL = `
  SELECT r.status::text            AS status,
         ST_Y(r.pickup::geometry)            AS pickup_lat,
         ST_X(r.pickup::geometry)            AS pickup_lng,
         p.legal_name              AS legal_name,
         p.provider_class::text    AS provider_class,
         ST_Y(p.last_position::geometry)     AS position_lat,
         ST_X(p.last_position::geometry)     AS position_lng
    FROM trip_share_tokens t
    JOIN service_requests r ON r.id = t.request_id
    LEFT JOIN offers o    ON o.request_id = r.id
                         AND o.status = 'ACCEPTED'
                         AND r.status::text = ANY($2::text[])
    LEFT JOIN providers p ON p.id = o.provider_id
   WHERE t.token = $1
     AND t.expires_at > now()`;

@Controller("trips")
@UseGuards(RateLimitGuard)
export class TripsController {
  constructor(
    @Inject(PG_POOL) private readonly pool: pg.Pool,
    @Inject(ROUTING_PORT) private readonly routing: RoutingPort,
  ) {}

  /**
   * The live state of one trip, for a recipient with no account.
   *
   * The position is coarsened to the SAME three decimals `position.ingest.ts` keeps an idle
   * provider's position at (~110 m): a family member waiting at home needs to know which side of
   * town the truck is on, not the door it is parked at. The customer's own tracking map is entitled
   * to the five-decimal active position because they are the person the platform is driving; a link
   * that can be forwarded, screenshotted or pasted into a group chat is not. The recipient's page is
   * never more precise than the platform's own idle record.
   */
  @Get(":shareToken/live")
  @Public()
  @RateLimit(TRIP_READS_PER_MINUTE, 60)
  async live(@Param("shareToken") rawToken: string): Promise<unknown> {
    const parsed = ShareTokenSchema.safeParse(rawToken);
    if (!parsed.success) {
      throw new DomainError("not_found", "this trip link is not valid");
    }
    const token = parsed.data;

    const result = await this.pool.query<TripRow>(TRIP_SQL, [token, [...PROVIDER_HELD_STATUSES]]);
    const found = result.rows[0];
    if (found === undefined) {
      // Unknown AND expired answer the same: a caller must not be able to tell them apart, because
      // that difference is exactly what a token-walking script would use.
      throw new DomainError("not_found", "this trip link is not valid");
    }

    // The provider's position, coarsened. Null until the first one arrives: a recipient is told
    // "we do not know yet" rather than shown a pin at (0, 0) in the Gulf of Guinea.
    const providerPosition =
      found.position_lat === null || found.position_lng === null
        ? null
        : // `false` — the IDLE precision, deliberately, on a route whose recipient is anyone holding
          // the link. The customer's own tracking map is entitled to the five-decimal active position
          // because they are the person the platform is driving; a link that can be forwarded,
          // screenshotted or pasted into a group chat is not. Both positions at the same three
          // decimals means this public page is never more precise than the platform's own idle record.
          reducePrecision({ lat: found.position_lat, lng: found.position_lng }, false);
    const pickup = reducePrecision({ lat: found.pickup_lat, lng: found.pickup_lng }, false);

    return {
      status: found.status,
      providerName: found.legal_name,
      providerClass: found.provider_class,
      pickup,
      providerPosition,
      etaSeconds: await this.etaFor(providerPosition, pickup),
      // Deliberately absent, listed here so a reviewer does not have to guess what is missing and
      // why: the phone number, the customer's identity, the price, the exact address, the request id
      // and the provider id (docs/SECURITY.md §3-I).
    };
  }

  /**
   * How long until the provider arrives, from their last position.
   *
   * Live, from the same routing engine the customer's map uses: an ETA computed when the offer was
   * accepted would be wrong within a minute of the truck moving, and a recipient told the wrong
   * number plans around it. Null until a position arrives — an ETA from a guess is a lie with a
   * number attached.
   */
  private async etaFor(
    from: { readonly lat: number; readonly lng: number } | null,
    to: { readonly lat: number; readonly lng: number },
  ): Promise<number | null> {
    if (from === null) return null;
    const route = await this.routing.route({ from, to });
    return Math.round(route.durationSeconds);
  }
}
