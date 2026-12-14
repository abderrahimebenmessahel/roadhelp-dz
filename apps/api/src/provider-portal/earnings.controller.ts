/**
 * The provider's own earnings history (docs/API-DESIGN.md §4).
 *
 *   GET /v1/providers/me/earnings?month=2026-11
 *
 * INFORMATIONAL, and that word is load-bearing. The platform takes no commission and moves no money
 * (AGENTS.md: cash-first, payments behind a flag that is off) — so this route shows what the jobs a
 * provider completed were worth, computed from the SAME price snapshot the customer paid, and never
 * a balance, never a payout, never a fee. A provider reading it is reconciling their own cash; the
 * platform is not paying them.
 *
 * The scope rule: one provider sees their OWN jobs. The filter is the caller's provider row (from
 * their own accepted offers), so there is no month, no provider id and no amount in this response
 * that another provider could reach by changing a query parameter.
 */

import { Controller, Get, Inject, Query, UseGuards } from "@nestjs/common";
import pg from "pg";
import { z } from "zod";
import { ValidationError } from "@roadhelp/shared";
import { CurrentCaller, requireCaller } from "../audit/caller.decorator.js";
import type { Caller } from "../audit/audit-log.service.js";
import { PG_POOL } from "../app.tokens.js";
import { RateLimit, RateLimitGuard } from "../dispatch/rate-limit.guard.js";
import { providerIdFor } from "../dispatch/provider-scope.js";

/** `YYYY-MM`. A month this app can reason about, and nothing else — no free-text date range. */
const MonthSchema = z
  .string()
  .regex(/^\d{4}-(0[1-9]|1[0-2])$/, "month must be YYYY-MM, for example 2026-11");

/** A quiet route a provider checks occasionally, not a poll. */
const EARNINGS_PER_MINUTE = 30;

/** One completed job, as the provider's history shows it. */
interface EarningRow {
  id: string;
  /**
   * The jsonb column, read as it comes back rather than as it is supposed to be.
   *
   * It is `not null` and always written from a `PriceSnapshot` (ADR-0010), so a missing field is a
   * corrupt row rather than a state — but a route a provider uses to reconcile cash must not turn
   * "corrupt" into a thrown 500. The mapper below reports zero for such a row, which is what the
   * comment beside it says; a type annotation alone would only be a promise the database can break.
   */
  price_snapshot: { readonly totalMinor?: unknown; readonly currency?: unknown } | null;
  agreed_price_minor: number | null;
  done_at: Date;
}

const EARNINGS_SQL = `
  SELECT r.id,
         r.price_snapshot,
         r.agreed_price_minor,
         h.created_at AS done_at
    FROM offers o
    JOIN service_requests r       ON r.id = o.request_id
    JOIN request_status_history h ON h.request_id = r.id AND h.to_status = 'DONE'
   WHERE o.provider_id = $1
     AND o.status = 'ACCEPTED'
     AND h.created_at >= $2
     AND h.created_at <  $3
   ORDER BY h.created_at DESC`;

/**
 * The month's window, as a half-open [from, to) pair of dates.
 *
 * Half-open because "2026-11" means the whole of November: a request completed at 00:00 on 1 December
 * belongs to December, and a `<=` on the end would quietly bill the first hour of the next month to
 * this one.
 */
function monthWindow(month: string): { readonly from: Date; readonly to: Date } {
  // Sliced and converted rather than split-and-cast: the schema has already refused anything that is
  // not `YYYY-MM`, and a tuple assertion on `split("-")` is a cast that `noUncheckedIndexedAccess`
  // exists to make unnecessary.
  const year = Number(month.slice(0, 4));
  const monthNumber = Number(month.slice(5, 7));
  return {
    from: new Date(Date.UTC(year, monthNumber - 1, 1)),
    to: new Date(Date.UTC(year, monthNumber, 1)),
  };
}

@Controller("providers")
@UseGuards(RateLimitGuard)
export class EarningsController {
  constructor(@Inject(PG_POOL) private readonly pool: pg.Pool) {}

  /**
   * What this provider's completed jobs were worth in one month.
   *
   * The total is the sum of the requests' own frozen price snapshots — the price the CUSTOMER paid,
   * never one the provider or the platform adjusted afterwards (ADR-0010). The request id is
   * returned because a provider reconciling cash needs to name the job, and it is their own job.
   */
  @Get("me/earnings")
  @RateLimit(EARNINGS_PER_MINUTE, 60)
  async earnings(
    @Query("month") rawMonth: string,
    @CurrentCaller() caller: Caller | null,
  ): Promise<unknown> {
    const user = requireCaller(caller);
    const parsed = MonthSchema.safeParse(rawMonth);
    if (!parsed.success) {
      // The same error the rest of the API answers with for a malformed parameter: a 400 the client
      // can act on, not a Zod internals leak (AGENTS.md §2.7).
      throw new ValidationError(
        `month must be YYYY-MM, for example 2026-11; got ${String(rawMonth)}`,
      );
    }
    const providerId = await providerIdFor(this.pool, user.userId, user.role);
    const { from, to } = monthWindow(parsed.data);

    const rows = await this.pool.query<EarningRow>(EARNINGS_SQL, [providerId, from, to]);
    const items = rows.rows.map((row) => ({
      requestId: row.id,
      completedAt: row.done_at,
      // The request's own frozen snapshot: the price the CUSTOMER paid, never one recalculated here
      // (ADR-0010). The column is `not null` in the migration, so these fallbacks are the
      // typechecker's rather than a real case — but a total that silently dropped a null job would be
      // worse than one that said zero for it, so they stay and they say zero.
      totalMinor:
        typeof row.agreed_price_minor === "number"
          ? row.agreed_price_minor
          : typeof row.price_snapshot?.totalMinor === "number"
            ? row.price_snapshot.totalMinor
            : 0,
      currency:
        typeof row.price_snapshot?.currency === "string" ? row.price_snapshot.currency : "DZD",
    }));

    // One currency per month: the tariff in force carries one, and a total across two currencies
    // would be a number nobody can act on.
    const currency = items[0]?.currency ?? "DZD";
    return {
      month: parsed.data,
      currency,
      jobCount: items.length,
      totalMinor: items.reduce((sum, item) => sum + item.totalMinor, 0),
      items,
    };
  }
}
