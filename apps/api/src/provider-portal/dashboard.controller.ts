/**
 * The provider's home numbers: today's informational earnings, the two rates, and notifications.
 *
 * THE RATES ARE DEFINED HERE, in SQL, because a percentage without a formula is a rumour:
 *
 *  - **acceptance** = ACCEPTED / (ACCEPTED + DECLINED + EXPIRED), over the provider's last 100 offers
 *    that reached a terminal answer, ordered by when they were answered (or expired). An offer that
 *    timed out is a missed offer and counts against the rate; an offer still OFFERED is not yet an
 *    event and is excluded.
 *  - **cancellation** = provider releases / jobs won, over the last 100 offers the provider accepted,
 *    ordered by response time. A release is the state machine's CANCELLED transition with
 *    `actor_role = 'PROVIDER'` (a customer's cancellation is not the driver's fault and is excluded).
 *
 * A rate with fewer than five events is `null`, and the app shows "—". A percentage from two taps is
 * noise dressed as a score.
 *
 * NOTIFICATIONS ARE DERIVED, not stored: verification status, open offers and the held job are the
 * only things a provider must act on right now, and they are already rows. There is no read/unread
 * state to drift, and the list disappears when the underlying fact does.
 */

import { Controller, Get, Inject, UseGuards } from "@nestjs/common";
import pg from "pg";
import { CurrentCaller, requireCaller } from "../audit/caller.decorator.js";
import type { Caller } from "../audit/audit-log.service.js";
import { PG_POOL } from "../app.tokens.js";
import { RateLimit, RateLimitGuard } from "../dispatch/rate-limit.guard.js";
import { providerIdFor } from "../dispatch/provider-scope.js";

/** A home screen is opened, not polled in a loop; the offers list has its own cadence. */
const DASHBOARD_PER_MINUTE = 60;

/** The sample window the formulas use, and the floor below which a rate is not shown. */
const RATE_WINDOW = 100;
const MIN_SAMPLE = 5;

/** Algiers is the product's local day; a "today" in UTC would roll over at 01:00 local. */
const LOCAL_TIME_ZONE = "Africa/Algiers";

interface TodayRow {
  readonly total_minor: number;
  readonly jobs: number;
  readonly currency: string | null;
}

interface RateRow {
  readonly total: number;
  readonly matched: number;
}

interface ProviderRow {
  readonly status: string;
  readonly updated_at: Date;
}

interface OfferRow {
  readonly id: string;
  readonly expires_at: Date;
  readonly created_at: Date;
}

interface HeldRow {
  readonly id: string;
  readonly status: string;
}

@Controller("providers")
@UseGuards(RateLimitGuard)
export class DashboardController {
  constructor(@Inject(PG_POOL) private readonly pool: pg.Pool) {}

  @Get("me/dashboard")
  @RateLimit(DASHBOARD_PER_MINUTE, 60)
  async dashboard(@CurrentCaller() caller: Caller | null): Promise<unknown> {
    const user = requireCaller(caller);
    const providerId = await providerIdFor(this.pool, user.userId, user.role);

    const [today, acceptance, cancellation, provider, offers, held] = await Promise.all([
      this.pool.query<TodayRow>(
        `SELECT COALESCE(SUM(COALESCE(r.agreed_price_minor, (r.price_snapshot->>'totalMinor')::int)), 0)::int AS total_minor,
                COUNT(*)::int AS jobs,
                MIN(r.price_snapshot->>'currency') AS currency
           FROM offers o
           JOIN service_requests r ON r.id = o.request_id
           JOIN request_status_history h
             ON h.request_id = r.id AND h.to_status = 'DONE'
          WHERE o.provider_id = $1 AND o.status = 'ACCEPTED'
            AND h.created_at >=
              date_trunc('day', now() AT TIME ZONE '${LOCAL_TIME_ZONE}') AT TIME ZONE '${LOCAL_TIME_ZONE}'`,
        [providerId],
      ),
      this.pool.query<RateRow>(
        `WITH recent AS (
           SELECT status FROM offers
            WHERE provider_id = $1 AND status IN ('ACCEPTED', 'DECLINED', 'EXPIRED')
            ORDER BY COALESCE(responded_at, expires_at) DESC
            LIMIT ${String(RATE_WINDOW)}
         )
         SELECT COUNT(*)::int AS total,
                COUNT(*) FILTER (WHERE status = 'ACCEPTED')::int AS matched
           FROM recent`,
        [providerId],
      ),
      this.pool.query<RateRow>(
        `WITH won AS (
           SELECT request_id FROM offers
            WHERE provider_id = $1 AND responded_at IS NOT NULL
              AND status IN ('ACCEPTED', 'CANCELLED')
            ORDER BY responded_at DESC
            LIMIT ${String(RATE_WINDOW)}
         )
         SELECT COUNT(*)::int AS total,
                COUNT(*) FILTER (
                  WHERE EXISTS (
                    SELECT 1 FROM request_status_history h
                     WHERE h.request_id = won.request_id
                       AND h.to_status = 'CANCELLED'
                       AND h.actor_role = 'PROVIDER'
                  )
                )::int AS matched
           FROM won`,
        [providerId],
      ),
      this.pool.query<ProviderRow>(
        "SELECT status::text AS status, updated_at FROM providers WHERE id = $1",
        [providerId],
      ),
      this.pool.query<OfferRow>(
        `SELECT id, expires_at, created_at
           FROM offers
          WHERE provider_id = $1 AND status = 'OFFERED'
          ORDER BY created_at DESC LIMIT 3`,
        [providerId],
      ),
      this.pool.query<HeldRow>(
        `SELECT r.id, r.status::text AS status
           FROM offers o JOIN service_requests r ON r.id = o.request_id
          WHERE o.provider_id = $1 AND o.status = 'ACCEPTED'
            AND r.status = ANY($2::request_status[])
          ORDER BY o.responded_at DESC LIMIT 1`,
        [providerId, ["ACCEPTED", "EN_ROUTE", "ARRIVED", "LOADING", "IN_PROGRESS"]],
      ),
    ]);

    const todayRow = today.rows[0];
    const acceptanceRow = acceptance.rows[0] ?? { total: 0, matched: 0 };
    const cancellationRow = cancellation.rows[0] ?? { total: 0, matched: 0 };
    const providerRow = provider.rows[0];

    const notifications: {
      id: string;
      kind: string;
      createdAt: string;
      params: Record<string, string | number>;
    }[] = [];

    if (providerRow !== undefined && providerRow.status !== "VERIFIED") {
      notifications.push({
        id: `verification:${providerRow.status}`,
        kind: providerRow.status === "PENDING" ? "VERIFICATION_PENDING" : "ACCOUNT_SUSPENDED",
        createdAt: providerRow.updated_at.toISOString(),
        params: { status: providerRow.status },
      });
    }
    for (const offer of offers.rows) {
      notifications.push({
        id: `offer:${offer.id}`,
        kind: "OPEN_OFFER",
        createdAt: offer.created_at.toISOString(),
        params: { offerId: offer.id, expiresAt: offer.expires_at.toISOString() },
      });
    }
    const heldRow = held.rows[0];
    if (heldRow !== undefined) {
      notifications.push({
        id: `job:${heldRow.id}`,
        kind: "ACTIVE_JOB",
        createdAt: new Date().toISOString(),
        params: { requestId: heldRow.id, status: heldRow.status },
      });
    }

    return {
      today: {
        totalMinor: todayRow?.total_minor ?? 0,
        currency: todayRow?.currency ?? "DZD",
        jobs: todayRow?.jobs ?? 0,
      },
      acceptance: this.rate(acceptanceRow.total, acceptanceRow.matched),
      cancellation: this.rate(cancellationRow.total, cancellationRow.matched),
      window: RATE_WINDOW,
      minSample: MIN_SAMPLE,
      notifications,
    };
  }

  /** A rate, or null below the sample floor. Rounded to four decimals, not a percentage string. */
  private rate(
    total: number,
    matched: number,
  ): {
    readonly rate: number | null;
    readonly matched: number;
    readonly total: number;
  } {
    return {
      rate: total < MIN_SAMPLE ? null : Math.round((matched / total) * 10_000) / 10_000,
      matched,
      total,
    };
  }
}
