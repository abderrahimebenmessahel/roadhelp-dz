/**
 * Where a provider should wait (docs/API-DESIGN.md §4).
 *
 *   GET /v1/providers/me/staging-suggestions
 *
 * The product's answer to "where is the next job likely to be": the pickups of the requests that
 * were actually dispatched in the last two weeks, bucketed into ~1.1 km cells, counted, and ranked.
 *
 * THE RULE THIS FILE EXISTS TO ENFORCE (docs/SECURITY.md §5): the suggestion is an AGGREGATE of
 * DEMAND, and never another provider's position. A cell says "twelve drivers needed help here", not
 * "Kamel is parked there" — a provider's exact position is their own business, and a platform that
 * showed where competitors wait would be a surveillance tool, not a dispatcher. So the query reads
 * `service_requests` (customer demand) and never `providers.last_position`.
 *
 * It is filtered by the CALLER'S OWN provider class: a tyre-change provider waiting where tow jobs
 * happen is a suggestion that costs them a trip, so the class filter is part of the answer rather
 * than a courtesy. The class is the one who actually served each request, read through its ACCEPTED
 * offer — a request's provider class is a fact about the job, not a guess from the vehicle.
 */

import { Controller, Get, Inject, UseGuards } from "@nestjs/common";
import pg from "pg";
import { CurrentCaller, requireCaller } from "../audit/caller.decorator.js";
import type { Caller } from "../audit/audit-log.service.js";
import { PG_POOL } from "../app.tokens.js";
import { RateLimit, RateLimitGuard } from "../dispatch/rate-limit.guard.js";
import { providerIdFor } from "../dispatch/provider-scope.js";

/** How much history counts as "recent demand". Two weeks tracks a season, and nothing older. */
const WINDOW_DAYS = 14;

/**
 * The side of a cell, in degrees.
 *
 * 0.01° is about 1.1 km: big enough that the count is meaningful in a pilot with a few hundred
 * requests, and small enough that "this side of Sétif" is a place a provider can drive to. A coarser
 * grid would answer "somewhere in the wilaya", which nobody can act on. The SQL rounds to this many
 * degrees (`round(..., 2)`) and the response reports the same two decimals, so all three agree.
 */
const CELL_DEGREES = 0.01;

/** The edge of a cell, as the response reports it, so a client can draw it without knowing our maths. */
const CELL_RADIUS_METERS = 1100;

/** Below this a count is noise: one request in two weeks is an anecdote, not a place to wait. */
const MIN_REQUESTS_PER_CELL = 3;

/** How many cells are worth a provider's attention. More is a list nobody reads. */
const MAX_CELLS = 8;

/** The decimals a cell's centre is reported to, matching `CELL_DEGREES` (0.01 → 2). */
const CELL_DECIMALS = Math.round(Math.log10(1 / CELL_DEGREES));

/** A quiet read over one table, and a provider can refresh it — so a modest budget. */
const SUGGESTIONS_PER_MINUTE = 30;

/** One cell of the coarse demand heatmap. */
interface DemandCell {
  lat: number;
  lng: number;
  requests: number;
}

/**
 * Requests that were DISPATCHED — the driver confirmed and a round went out.
 *
 * A request cancelled before confirmation (DRAFT, PENDING_PRICING, AWAITING_CONFIRMATION) is a
 * driver who asked a question and did not need an answer; counting it as demand would send providers
 * to where nobody wanted a tow.
 */
/**
 * The demand heatmap, bucketed into ~1.1 km cells.
 *
 * `pickup` is a `geography`, and PostGIS's `ST_X`/`ST_Y` take a `geometry` — so the column is cast
 * once here. That is a PostGIS rule, not a preference: `ST_Y(r.pickup)` fails with
 * `function st_y(geography) does not exist` the first time the route runs, which is exactly the kind
 * of error only a live stack surfaces.
 */
/**
 * The demand heatmap, bucketed into ~1.1 km cells.
 *
 * Two PostGIS/schema facts are encoded here rather than discovered at runtime:
 *
 *  - `pickup` is a `geography` and PostGIS's `ST_X`/`ST_Y` take a `geometry`, so the cast is part of
 *    the query (`function st_y(geography) does not exist` was a real 500 before it was added);
 *  - `provider_class` lives on `providers`, NOT on `service_requests` — a request's class is the class
 *    of the provider who took it, reached through the ACCEPTED offer. Filtering on a column the table
 *    does not have would 500 on every call.
 *
 * So the class filter joins through `offers`: a request's demand belongs to the class that actually
 * served it, which is the signal a provider of that class wants.
 */
const DEMAND_SQL = `
  SELECT round(ST_Y(r.pickup::geometry)::numeric, 2) AS lat,
         round(ST_X(r.pickup::geometry)::numeric, 2) AS lng,
         count(DISTINCT r.id)::int                   AS requests
    FROM service_requests r
    JOIN offers o     ON o.request_id = r.id AND o.status = 'ACCEPTED'
    JOIN providers p  ON p.id = o.provider_id AND p.provider_class = $1::provider_class
   WHERE r.created_at >= now() - make_interval(days => $2)
     AND r.status NOT IN ('DRAFT', 'PENDING_PRICING', 'AWAITING_CONFIRMATION')
   GROUP BY lat, lng
  HAVING count(DISTINCT r.id) >= $3
   ORDER BY requests DESC, lat, lng
   LIMIT $4`;

/** The caller's own class, read from their row rather than taken from the query. */
const PROVIDER_CLASS_SQL =
  "SELECT provider_class::text AS provider_class FROM providers WHERE id = $1";

@Controller("providers")
@UseGuards(RateLimitGuard)
export class StagingController {
  constructor(@Inject(PG_POOL) private readonly pool: pg.Pool) {}

  /**
   * The coarse demand heatmap for this provider's class.
   *
   * The provider's own class is read from their row rather than taken from the query: a provider who
   * could ask for another class's heatmap would learn where a different trade's demand is, which is
   * not theirs to see and which would bias the pilot's data.
   */
  @Get("me/staging-suggestions")
  @RateLimit(SUGGESTIONS_PER_MINUTE, 60)
  async suggestions(@CurrentCaller() caller: Caller | null) {
    const user = requireCaller(caller);
    const providerId = await providerIdFor(this.pool, user.userId, user.role);

    const row = await this.pool.query<{ provider_class: string }>(PROVIDER_CLASS_SQL, [providerId]);
    const providerClass = row.rows[0]?.provider_class;
    if (providerClass === undefined) {
      // The scope helper already read a row; a class that is not there is a defect, not a state.
      throw new Error(`provider ${providerId} has no provider_class`);
    }

    const cells = await this.pool.query<DemandCell>(DEMAND_SQL, [
      providerClass,
      WINDOW_DAYS,
      MIN_REQUESTS_PER_CELL,
      MAX_CELLS,
    ]);

    return {
      windowDays: WINDOW_DAYS,
      cellRadiusMeters: CELL_RADIUS_METERS,
      providerClass,
      generatedAt: new Date(),
      // Rounded to the cell's own resolution, never finer: the response is a heatmap, and a caller
      // that needs a pickup's exact coordinates is not who this route is for.
      cells: cells.rows.map((cell) => ({
        center: {
          lat: Number(Number(cell.lat).toFixed(CELL_DECIMALS)),
          lng: Number(Number(cell.lng).toFixed(CELL_DECIMALS)),
        },
        requests: cell.requests,
      })),
    };
  }
}
