/**
 * Unit tests for the two authenticated provider-portal routes.
 *
 * WHAT THESE GUARD (docs/API-DESIGN.md §4):
 *
 *  1. the SCOPE: the provider id is read from the caller's own row, never from a query parameter, so
 *     no month or class in a URL can point at another provider's money or another trade's demand;
 *  2. the MONEY is the request's own frozen price snapshot — the price the CUSTOMER paid — and never
 *     one recalculated or adjusted here (ADR-0010);
 *  3. the HEATMAP is an aggregate of DEMAND: the query reads `service_requests` and never a
 *     provider's `last_position`, so no cell can name where a competitor is parked
 *     (docs/SECURITY.md §5);
 *  4. the month is `YYYY-MM` or nothing, so a free-text date range is refused before a query runs.
 *
 * The database is not involved: the joins, the half-open month window and the class bucket are
 * covered by test/provider-portal.integration.spec.ts against a real PostgreSQL container.
 */

import { describe, expect, it } from "vitest";
import { ValidationError } from "@roadhelp/shared";
import type pg from "pg";
import type { Caller } from "../audit/audit-log.service.js";
import { EarningsController } from "./earnings.controller.js";
import { StagingController } from "./staging.controller.js";

const PROVIDER_USER = "11111111-1111-4111-a111-111111111111";
const PROVIDER_ROW = "55555555-5555-4555-a555-555555555555";
const OTHER_USER = "22222222-2222-4222-a222-222222222222";
const REQUEST = "33333333-3333-4333-a333-333333333333";

const PROVIDER_CALLER: Caller = { userId: PROVIDER_USER, role: "PROVIDER" };
const CUSTOMER_CALLER: Caller = { userId: OTHER_USER, role: "CUSTOMER" };

/** Each query the controllers issue, with its parameters, in the order it ran. */
interface Call {
  readonly text: string;
  readonly values: readonly unknown[];
}

/** What the pool answers for each query, chosen by a fragment of its text. */
interface FakeRows {
  /** The provider row behind the caller: absent means no row at all. */
  readonly providerId?: string | undefined;
  readonly providerStatus?: string | undefined;
  /** The caller's own class, read by the staging route. */
  readonly providerClass?: string | undefined;
  /** The earnings rows for the month. */
  readonly earnings?: readonly Record<string, unknown>[] | undefined;
  /** The demand cells. */
  readonly cells?: readonly { lat: number; lng: number; requests: number }[] | undefined;
}

function fakePool(rows: FakeRows): { pool: pg.Pool; calls: Call[] } {
  const calls: Call[] = [];
  const pool = {
    query: (text: string, values?: unknown[]) => {
      calls.push({ text, values: values ?? [] });
      if (text.includes("SELECT id, status FROM providers WHERE user_id")) {
        return Promise.resolve({
          rowCount: rows.providerId === undefined ? 0 : 1,
          rows:
            rows.providerId === undefined
              ? []
              : [{ id: rows.providerId, status: rows.providerStatus ?? "VERIFIED" }],
        });
      }
      if (text.includes("SELECT provider_class::text")) {
        return Promise.resolve({
          rowCount: rows.providerClass === undefined ? 0 : 1,
          rows: rows.providerClass === undefined ? [] : [{ provider_class: rows.providerClass }],
        });
      }
      if (text.includes("FROM offers o")) {
        return Promise.resolve({ rowCount: rows.earnings?.length ?? 0, rows: rows.earnings ?? [] });
      }
      if (text.includes("count(DISTINCT r.id)")) {
        return Promise.resolve({ rowCount: rows.cells?.length ?? 0, rows: rows.cells ?? [] });
      }
      return Promise.resolve({ rowCount: 0, rows: [] });
    },
  };
  return { pool: pool as unknown as pg.Pool, calls };
}

function earnings(rows: FakeRows): { controller: EarningsController; calls: Call[] } {
  const { pool, calls } = fakePool(rows);
  return { controller: new EarningsController(pool), calls };
}

function staging(rows: FakeRows): { controller: StagingController; calls: Call[] } {
  const { pool, calls } = fakePool(rows);
  return { controller: new StagingController(pool), calls };
}

/** The error a route throws, unwrapped for the assertions below. */
async function caught(build: Promise<unknown>): Promise<Error> {
  const error = await build.catch((caughtError: unknown) => caughtError);
  if (!(error instanceof Error)) throw new Error(`expected an Error, got ${String(error)}`);
  return error;
}

/** One completed job as the earnings query returns it. */
function earning(requestId: string, totalMinor: number, doneAt: string) {
  return {
    id: requestId,
    price_snapshot: { totalMinor, currency: "DZD", distanceMeters: 1000, capApplied: false },
    done_at: new Date(doneAt),
  };
}

describe("GET /v1/providers/me/earnings", () => {
  it("refuses a month that is not YYYY-MM before any query runs", async () => {
    // "November" is what a person types. The route answers 400 rather than parsing it into a month
    // nobody asked for, and it does so before a scope read — a malformed parameter is the client's
    // bug, not the database's.
    const { controller: built, calls } = earnings({ providerId: PROVIDER_ROW });

    const error = await caught(built.earnings("November", PROVIDER_CALLER));

    expect(error).toBeInstanceOf(ValidationError);
    expect(error.message).toContain("YYYY-MM");
    expect(calls).toHaveLength(0);
  });

  it("sums the caller's own month, newest first, from the frozen snapshots", async () => {
    const { controller: built } = earnings({
      providerId: PROVIDER_ROW,
      earnings: [
        earning(REQUEST, 4500, "2026-11-20T10:00:00Z"),
        earning("44444444-4444-4444-a444-444444444444", 3000, "2026-11-02T08:30:00Z"),
      ],
    });

    const body = (await built.earnings("2026-11", PROVIDER_CALLER)) as {
      month: string;
      currency: string;
      jobCount: number;
      totalMinor: number;
      items: readonly { requestId: string; totalMinor: number }[];
    };

    expect(body.month).toBe("2026-11");
    expect(body.currency).toBe("DZD");
    expect(body.jobCount).toBe(2);
    // The price the CUSTOMER paid, summed: the platform takes no commission and moves no money.
    expect(body.totalMinor).toBe(7500);
    expect(body.items.map((item) => item.requestId)).toEqual([
      REQUEST,
      "44444444-4444-4444-a444-444444444444",
    ]);
    expect(body.items[0]?.totalMinor).toBe(4500);
  });

  it("answers a month with no jobs as an empty history, not an error", async () => {
    // A provider who joined in December reads November. That is a real question with a real answer,
    // and the answer is zero: an empty month is not a 404.
    const { controller: built } = earnings({ providerId: PROVIDER_ROW, earnings: [] });

    const body = (await built.earnings("2026-11", PROVIDER_CALLER)) as {
      jobCount: number;
      totalMinor: number;
      currency: string;
      items: readonly unknown[];
    };

    expect(body.jobCount).toBe(0);
    expect(body.totalMinor).toBe(0);
    expect(body.currency).toBe("DZD");
    expect(body.items).toEqual([]);
  });

  it("reads the provider id from the caller's own row, not from the query", async () => {
    const { controller: built, calls } = earnings({
      providerId: PROVIDER_ROW,
      earnings: [earning(REQUEST, 4500, "2026-11-20T10:00:00Z")],
    });

    await built.earnings("2026-11", PROVIDER_CALLER);

    // The scope read runs first, and the earnings query is parameterised with that row's id — the
    // URL carries a month and nothing else that selects a provider.
    expect(calls[0]?.values).toEqual([PROVIDER_USER]);
    expect(calls[1]?.values).toEqual([
      PROVIDER_ROW,
      new Date(Date.UTC(2026, 10, 1)),
      new Date(Date.UTC(2026, 11, 1)),
    ]);
  });

  it("refuses a customer, and never reads a provider row for them", async () => {
    const { controller: built, calls } = earnings({ providerId: PROVIDER_ROW });

    const error = await caught(built.earnings("2026-11", CUSTOMER_CALLER));

    expect(error.message).toContain("only a PROVIDER");
    // The role check comes before the row read: a customer must not even be looked up.
    expect(calls).toHaveLength(0);
  });
});

describe("GET /v1/providers/me/staging-suggestions", () => {
  it("reads the caller's own class and returns the cells above the threshold", async () => {
    const { controller: built } = staging({
      providerId: PROVIDER_ROW,
      providerClass: "TOW_TRUCK",
      cells: [
        { lat: 36.75, lng: 3.06, requests: 12 },
        { lat: 36.75, lng: 3.07, requests: 5 },
      ],
    });

    const body = (await built.suggestions(PROVIDER_CALLER)) as {
      windowDays: number;
      cellRadiusMeters: number;
      providerClass: string;
      cells: readonly { center: { lat: number; lng: number }; requests: number }[];
    };

    expect(body.providerClass).toBe("TOW_TRUCK");
    expect(body.windowDays).toBe(14);
    expect(body.cellRadiusMeters).toBe(1100);
    expect(body.cells).toEqual([
      { center: { lat: 36.75, lng: 3.06 }, requests: 12 },
      { center: { lat: 36.75, lng: 3.07 }, requests: 5 },
    ]);
  });

  it("reports a cell centre to the cell's own resolution, never finer", async () => {
    // A suggestion that pinpoints a pickup is a location leak wearing a demand costume: the centre
    // is rounded to two decimals, and the rounding is asserted rather than described.
    const { controller: built } = staging({
      providerId: PROVIDER_ROW,
      providerClass: "MOBILE_MECHANIC",
      cells: [{ lat: 36.75329123, lng: 3.05874123, requests: 7 }],
    });

    const body = (await built.suggestions(PROVIDER_CALLER)) as {
      cells: readonly { center: { lat: number; lng: number } }[];
    };

    expect(body.cells[0]?.center).toEqual({ lat: 36.75, lng: 3.06 });
  });

  it("queries demand only, and never a provider's position", async () => {
    const { controller: built, calls } = staging({
      providerId: PROVIDER_ROW,
      providerClass: "TOW_TRUCK",
      cells: [],
    });

    await built.suggestions(PROVIDER_CALLER);

    const demand = calls.find((call) => call.text.includes("count(DISTINCT r.id)"));
    expect(demand).toBeDefined();
    expect(demand?.text).toContain("service_requests");
    // The rule this route exists to enforce (docs/SECURITY.md §5): no cell may name where another
    // provider is parked, so no query in this route may read a position column at all.
    expect(demand?.text).not.toContain("last_position");
    expect(demand?.text).not.toContain("providers.last_position");
    // The class comes from the caller's own row, so the demand query is parameterised with it
    // rather than with anything the URL could carry.
    expect(demand?.values[0]).toBe("TOW_TRUCK");
  });

  it("answers an empty cell list as a real answer, not an error", async () => {
    // A provider whose class had no cell above the minimum in the window gets an empty list. "There
    // is nowhere in particular yet" is an answer; a 404 would be a lie.
    const { controller: built } = staging({
      providerId: PROVIDER_ROW,
      providerClass: "FUEL_DELIVERY",
      cells: [],
    });

    const body = (await built.suggestions(PROVIDER_CALLER)) as { cells: readonly unknown[] };

    expect(body.cells).toEqual([]);
  });

  it("refuses a caller who is not a verified provider, with the shared scope helper", async () => {
    // Three distinct answers, because a client that cannot tell them apart cannot fix itself: a
    // customer, an account with no provider row, and a provider who has not been verified.
    const customer = await caught(
      staging({ providerId: PROVIDER_ROW, providerClass: "TOW_TRUCK" }).controller.suggestions(
        CUSTOMER_CALLER,
      ),
    );
    const noRow = await caught(
      staging({ providerId: undefined }).controller.suggestions(PROVIDER_CALLER),
    );
    const pending = await caught(
      staging({ providerId: PROVIDER_ROW, providerStatus: "PENDING" }).controller.suggestions(
        PROVIDER_CALLER,
      ),
    );

    expect(customer.message).toContain("only a PROVIDER");
    expect(noRow.message).toContain("not registered as a provider");
    expect(pending.message).toContain("not been verified");
  });
});
