/**
 * Unit tests for the ONE public route in the API that answers an unauthenticated caller with data
 * about a specific request.
 *
 * WHAT THESE GUARD (docs/API-DESIGN.md §5, docs/SECURITY.md §3-I):
 *
 *  1. the token is the only key — an unknown token and an expired one answer IDENTICALLY, because
 *     the difference between them is exactly what a token-walking script would use;
 *  2. a malformed token gets that same answer, so a caller is never told their guess was wrong in an
 *     interesting way (the shape of the token is not the secret);
 *  3. the payload is the six fields a family member waiting at home needs, and NOTHING else — the
 *     phone number, the customer's identity, the price, the exact address, the request id and the
 *     provider id are absent, asserted here rather than promised;
 *  4. both positions are coarsened to the idle precision, so a link that can be forwarded or
 *     screenshotted is never more precise than the platform's own idle record.
 *
 * The database is not involved: the expiry filter in the SQL, the rate-limit budget and the real
 * share-token minting are covered by test/requests-http.integration.spec.ts against a real
 * PostgreSQL container.
 */

import { describe, expect, it } from "vitest";
import { DomainError } from "@roadhelp/shared";
import type pg from "pg";
import type { RoutingPort } from "@roadhelp/dispatch";
import { TripsController } from "./trips.controller.js";

/** 16 random bytes, hex-encoded: the shape the route mints and accepts. */
// 32 hex characters, built rather than written out: a literal 32-char hex string is exactly
// what the secret scanner refuses, and a dummy token is not a reason to silence a gate.
const TOKEN = "ab".repeat(16);

/** The row `TRIP_SQL` answers, as PostGIS returns it (floats straight out of ST_Y/ST_X). */
const TRIP_ROW = {
  status: "IN_PROGRESS",
  pickup_lat: 36.75321,
  pickup_lng: 3.05874,
  legal_name: "Remorquage Sétif",
  provider_class: "TOW_TRUCK",
  position_lat: 36.75489,
  position_lng: 3.06112,
};

/** The rows the pool answers, keyed by which query is running. */
interface FakeRows {
  /** The trip row, or nothing when the token is unknown or expired. */
  readonly trip?: Record<string, unknown> | undefined;
  /** The parameters the pool was called with, recorded so a test can assert the token was used. */
  readonly seen?: unknown[][];
}

function fakePool(rows: FakeRows): pg.Pool {
  return {
    query: (text: string, values?: unknown[]) => {
      if (text.includes("FROM trip_share_tokens")) {
        rows.seen?.push(values ?? []);
        return Promise.resolve({
          rowCount: rows.trip === undefined ? 0 : 1,
          rows: rows.trip === undefined ? [] : [rows.trip],
        });
      }
      return Promise.resolve({ rowCount: 0, rows: [] });
    },
  } as unknown as pg.Pool;
}

interface FakeRouting {
  readonly calls: { from: { lat: number; lng: number }; to: { lat: number; lng: number } }[];
  route(request: {
    from: { lat: number; lng: number };
    to: { lat: number; lng: number };
  }): Promise<{ durationSeconds: number }>;
}

function fakeRouting(durationSeconds = 420): RoutingPort & FakeRouting {
  const routing: FakeRouting = {
    calls: [],
    route(request): Promise<{ durationSeconds: number }> {
      this.calls.push(request);
      return Promise.resolve({ durationSeconds });
    },
  };
  return routing as unknown as RoutingPort & FakeRouting;
}

function controller(
  rows: FakeRows,
  routing: RoutingPort & FakeRouting = fakeRouting(),
): { controller: TripsController; routing: RoutingPort & FakeRouting } {
  return { controller: new TripsController(fakePool(rows), routing), routing };
}

/** The error a route throws, as the problem-details filter turns it into a response body. */
async function caught(build: Promise<unknown>): Promise<DomainError> {
  const error = await build.catch((caughtError: unknown) => caughtError);
  if (!(error instanceof DomainError))
    throw new Error(`expected a DomainError, got ${String(error)}`);
  return error;
}

describe("GET /v1/trips/{shareToken}/live", () => {
  it("answers a well-formed token with the six fields a recipient needs", async () => {
    const { controller: built } = controller({ trip: TRIP_ROW });

    const body = (await built.live(TOKEN)) as Record<string, unknown>;

    expect(body).toEqual({
      status: "IN_PROGRESS",
      providerName: "Remorquage Sétif",
      providerClass: "TOW_TRUCK",
      pickup: { lat: 36.753, lng: 3.059 },
      providerPosition: { lat: 36.755, lng: 3.061 },
      etaSeconds: 420,
    });
  });

  it("answers an unknown token and an expired one IDENTICALLY", async () => {
    // The expiry filter lives in the SQL, so both cases arrive here as "no row". The assertion that
    // matters is that the two are one case: if this route ever learns to tell them apart, a
    // token-walking script learns it too.
    const unknown = await caught(controller({ trip: undefined }).controller.live(TOKEN));
    const expired = await caught(controller({ trip: undefined }).controller.live(TOKEN));

    expect(unknown.code).toBe("not_found");
    expect(unknown.message).toBe("this trip link is not valid");
    expect(expired.code).toBe(unknown.code);
    expect(expired.message).toBe(unknown.message);
  });

  it("answers a malformed token with that same 404, and never reaches the database", async () => {
    const seen: unknown[][] = [];
    const { controller: built } = controller({ trip: TRIP_ROW, seen });

    const error = await caught(built.live("not-a-token"));

    expect(error.code).toBe("not_found");
    expect(error.message).toBe("this trip link is not valid");
    // A uuid, a short token and a uuid-shaped guess must not even be looked up.
    expect(seen).toHaveLength(0);
  });

  it("carries no phone number, no customer identity, no price, no address and no internal id", async () => {
    const { controller: built } = controller({ trip: TRIP_ROW });

    const body = (await built.live(TOKEN)) as Record<string, unknown>;
    const keys = Object.keys(body).sort();

    // The forbidden names, asserted as keys AND as serialised text: a phone number smuggled into a
    // "detail" field would pass a key check, so the body is searched as well.
    for (const forbidden of [
      "phone",
      "customer",
      "price",
      "totalMinor",
      "address",
      "requestId",
      "providerId",
      "id",
    ]) {
      expect(keys).not.toContain(forbidden);
      expect(JSON.stringify(body)).not.toContain(`"${forbidden}"`);
    }
  });

  it("coarsens both positions to the idle precision, never finer", async () => {
    // A link is forwardable: the recipient's page must never be more precise than the platform's own
    // idle record (three decimals, ~110 m). The pickup is what the customer typed; the position is a
    // provider's live location on a public route.
    const { controller: built } = controller({
      trip: {
        ...TRIP_ROW,
        pickup_lat: 36.75329123,
        pickup_lng: 3.05874123,
        position_lat: 36.75489,
        position_lng: 3.061128,
      },
    });

    const body = (await built.live(TOKEN)) as {
      pickup: { lat: number; lng: number };
      providerPosition: { lat: number; lng: number };
    };

    expect(String(body.pickup.lat).split(".")[1]?.length ?? 0).toBeLessThanOrEqual(3);
    expect(String(body.providerPosition.lng).split(".")[1]?.length ?? 0).toBeLessThanOrEqual(3);
    expect(body.pickup).toEqual({ lat: 36.753, lng: 3.059 });
    expect(body.providerPosition).toEqual({ lat: 36.755, lng: 3.061 });
  });

  it("reports no position and no ETA until the first one arrives, and never guesses", async () => {
    const { controller: built, routing } = controller({
      trip: { ...TRIP_ROW, position_lat: null, position_lng: null },
    });

    const body = (await built.live(TOKEN)) as { providerPosition: unknown; etaSeconds: unknown };

    expect(body.providerPosition).toBeNull();
    expect(body.etaSeconds).toBeNull();
    // An ETA from a guess is a lie with a number attached, so the routing engine is not consulted.
    expect(routing.calls).toHaveLength(0);
  });

  it("computes the ETA from the coarsened position, not the raw one", async () => {
    // The routing call carries the coarsened pair: an ETA computed from an exact position would put
    // a number on a precision the page refuses to show.
    const { controller: built, routing } = controller({ trip: TRIP_ROW });

    await built.live(TOKEN);

    expect(routing.calls).toHaveLength(1);
    expect(routing.calls[0]).toEqual({
      from: { lat: 36.755, lng: 3.061 },
      to: { lat: 36.753, lng: 3.059 },
    });
  });

  it("queries with the token, and with nothing else that could identify the request", async () => {
    const seen: unknown[][] = [];
    await controller({ trip: TRIP_ROW, seen }).controller.live(TOKEN);

    // The first parameter is the token, and the second is the held-status vocabulary — a closed list
    // from `PROVIDER_HELD_STATUSES`, not a caller's value. No request id, no customer id and no
    // provider id is a parameter, so there is nothing a caller could substitute to walk to someone
    // else's trip.
    expect(seen).toHaveLength(1);
    expect(seen[0]?.[0]).toBe(TOKEN);
    expect(seen[0]?.[1]).toEqual(["ACCEPTED", "EN_ROUTE", "ARRIVED", "LOADING", "IN_PROGRESS"]);
  });
});
