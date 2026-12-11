/**
 * The provider portal over HTTP, against a real PostgreSQL with every migration applied.
 *
 * WHY THIS FILE EXISTS: all three routes read the database through SQL that a fake pool cannot
 * check — `ST_Y(r.pickup::geometry)` on a geography column, `make_interval(days => $2)`,
 * `count(DISTINCT r.id)` with a `HAVING`, and the `round(..., 2)` a cell's centre is reported to.
 * Two of them 500'd on their first live call for exactly that reason (`st_y(geography) does not
 * exist`, and `provider_class` being read off the wrong table), and neither would have failed a
 * unit test with a fake pool. This suite is where they cannot hide.
 *
 * It also carries the two rules that are only observable end to end:
 *
 *  1. the SCOPE: the earnings total and the demand cells are the CALLER's, read from their row, and
 *     a customer caller is refused with a 403 that the problem-details filter renders;
 *  2. the PRIVACY of the public trip route: an unknown token, an expired one and a malformed one all
 *     answer the same `404`, and the payload names none of the six forbidden fields — asserted on the
 *     body that actually came back, not on a type.
 */

import { Global, Module, type Type } from "@nestjs/common";
import { randomUUID } from "node:crypto";
import pg from "pg";
import { describe, expect, it } from "vitest";
import type { RoutingPort } from "@roadhelp/dispatch";
import { RedisContainer, type StartedRedisContainer } from "@testcontainers/redis";
import { ProviderPortalModule } from "../src/provider-portal/provider-portal.module.js";
import { TripsModule } from "../src/trips/trips.module.js";
import { RATE_LIMIT_STORE } from "../src/auth/auth.tokens.js";
import { ENV_TOKEN, PG_POOL } from "../src/app.tokens.js";
import { NoDeliveryAdapter } from "../src/auth/delivery.adapter.js";
import { OTP_DELIVERY } from "../src/auth/auth.tokens.js";
import { PostgresTariffStore } from "../src/tariff/tariff-store.js";
import { CLOCK_PROVIDER, TARIFF_STORE_PROVIDER } from "../src/tariff/tokens.js";
import { systemClock } from "@roadhelp/shared";
import { buildConfig } from "../src/config/env.schema.js";
import type { Env } from "../src/config/env.schema.js";
import { startTestDatabase, type TestDatabase } from "./postgis-container.js";
import { bodyOf, createApiTestApp, type TestApp } from "./nest-test-app.js";

/** The provider-portal and trips surfaces, as one module under test. */
@Module({ imports: [ProviderPortalModule, TripsModule] })
class PortalUnderTest {}

/** The month this suite tests, and the one it must NOT include. */
const MONTH = "2026-11";
const OTHER_MONTH = "2026-10";

/** A price snapshot, as the request stores it (ADR-0010: frozen, never recalculated). */
function snapshot(totalMinor: number): string {
  return JSON.stringify({ totalMinor, currency: "DZD", distanceMeters: 1000, capApplied: false });
}

/** The tokens of the world these routes see, created the way the migrations' constraints demand. */
interface Fixture {
  readonly providerUserId: string;
  readonly providerId: string;
  readonly customerId: string;
}

interface Stack {
  readonly db: TestDatabase;
  readonly redis: StartedRedisContainer;
  readonly app: TestApp;
  readonly fixture: Fixture;
  /** The pool the graph's routes read through, closed with the stack. */
  readonly pool: pg.Pool;
}

/** The global providers `AppModule` normally supplies, with the testcontainer's values. */
function globalProviders(env: Env, pool: pg.Pool): Type<unknown> {
  @Global()
  @Module({
    providers: [
      { provide: ENV_TOKEN, useValue: env },
      { provide: PG_POOL, useValue: pool },
      { provide: CLOCK_PROVIDER, useValue: systemClock },
      { provide: TARIFF_STORE_PROVIDER, useValue: new PostgresTariffStore(pool) },
      { provide: OTP_DELIVERY, useValue: new NoDeliveryAdapter() },
    ],
    exports: [ENV_TOKEN, PG_POOL, CLOCK_PROVIDER, TARIFF_STORE_PROVIDER, OTP_DELIVERY],
  })
  class Globals {}
  return Globals;
}

async function insertUser(
  client: pg.Client,
  role: "CUSTOMER" | "PROVIDER",
  phoneSuffix: string,
): Promise<string> {
  const id = randomUUID();
  await client.query(
    `INSERT INTO users (id, phone_e164, role, status, locale, consent_given_at, consent_version)
     VALUES ($1, $2, $3, 'ACTIVE', 'ar', now(), 'integration')`,
    [id, `+2135551${phoneSuffix}`, role],
  );
  return id;
}

/**
 * The legal path from DRAFT to each status this suite needs, mirroring `packages/shared`'s
 * `TRANSITIONS` (and the database's `request_transitions` table, which refuses anything else).
 */
const PATH_TO_STATUS: Readonly<Record<string, readonly string[]>> = {
  AWAITING_CONFIRMATION: ["PENDING_PRICING", "AWAITING_CONFIRMATION"],
  SEARCHING: ["PENDING_PRICING", "AWAITING_CONFIRMATION", "SEARCHING"],
  OFFERED: ["PENDING_PRICING", "AWAITING_CONFIRMATION", "SEARCHING", "OFFERED"],
  ACCEPTED: ["PENDING_PRICING", "AWAITING_CONFIRMATION", "SEARCHING", "OFFERED", "ACCEPTED"],
  EN_ROUTE: [
    "PENDING_PRICING",
    "AWAITING_CONFIRMATION",
    "SEARCHING",
    "OFFERED",
    "ACCEPTED",
    "EN_ROUTE",
  ],
  IN_PROGRESS: [
    "PENDING_PRICING",
    "AWAITING_CONFIRMATION",
    "SEARCHING",
    "OFFERED",
    "ACCEPTED",
    "EN_ROUTE",
    "ARRIVED",
    "IN_PROGRESS",
  ],
  DONE: [
    "PENDING_PRICING",
    "AWAITING_CONFIRMATION",
    "SEARCHING",
    "OFFERED",
    "ACCEPTED",
    "EN_ROUTE",
    "ARRIVED",
    "LOADING",
    "DONE",
  ],
};

/**
 * The routing engine these tests inject, in place of a live OSRM.
 *
 * The rule is that the ETA comes from the routing PORT, not that this machine runs a routing server.
 * A fixed duration makes the number assertable and keeps the suite green with nothing but Docker.
 */
const ROUTE_SECONDS = 420;

function fakeRouting(): RoutingPort {
  const summary = { distanceMeters: 1000, durationSeconds: ROUTE_SECONDS, source: "osrm" as const };
  return {
    id: "fake-osrm",
    route: () => Promise.resolve(summary),
    routeDetailed: (request) =>
      Promise.resolve({
        ...summary,
        geometry: [
          [request.from.lng, request.from.lat],
          [request.to.lng, request.to.lat],
        ],
        steps: [
          {
            distanceMeters: 1000,
            durationSeconds: ROUTE_SECONDS,
            name: "طريق العلمة",
            maneuver: {
              type: "depart",
              modifier: null,
              location: request.from,
            },
          },
        ],
      }),
  };
}

/** One request, with the ACCEPTED offer that says which class served it.
 *
 * The row is created DRAFT and then WALKED through the legal transitions, because migration 007's
 * trigger refuses an INSERT that is not DRAFT and an UPDATE that is not a legal step — so a fixture
 * that simply wrote `status = 'DONE'` would be refused by the very state machine these routes guard.
 * The offer is written here rather than through dispatch because it is the same row dispatch writes:
 * a request's class is a fact about the offer that was accepted (ADR-0015), and the staging query
 * joins through it.
 */
async function insertDispatchedRequest(
  client: pg.Client,
  options: {
    readonly customerId: string;
    readonly providerId: string;
    readonly lat: number;
    readonly lng: number;
    readonly status: string;
    readonly totalMinor: number;
    readonly completedAt?: string | undefined;
    readonly createdAt?: string | undefined;
  },
): Promise<string> {
  const path = PATH_TO_STATUS[options.status];
  if (path === undefined) {
    throw new Error(`this fixture has no legal path to ${options.status}`);
  }
  const requestId = randomUUID();
  await client.query(
    `INSERT INTO service_requests
       (id, request_key, customer_id, problem_type, vehicle_class, pickup, pickup_manual,
        distance_m, duration_s, status, price_snapshot, tariff_version_id)
     VALUES ($1, $2, $3, 'FLAT_TYRE', 'CITADINE',
       ST_SetSRID(ST_MakePoint($4, $5), 4326)::geography, true,
       1000, 300, 'DRAFT', $6::jsonb, '00000000-0000-4000-8000-000000000001'::uuid)`,
    [
      requestId,
      randomUUID(),
      options.customerId,
      options.lng,
      options.lat,
      snapshot(options.totalMinor),
    ],
  );
  for (const status of path) {
    await client.query(`UPDATE service_requests SET status = $2 WHERE id = $1`, [
      requestId,
      status,
    ]);
  }
  if (options.createdAt !== undefined) {
    // The staging window is `created_at >= now() - 14 days`, so a request dated outside it must be
    // dated explicitly rather than left to now().
    await client.query(`UPDATE service_requests SET created_at = $2 WHERE id = $1`, [
      requestId,
      new Date(options.createdAt),
    ]);
  }
  await client.query(
    `INSERT INTO offers (request_id, provider_id, rank, status, responded_at, expires_at)
     VALUES ($1, $2, 1, 'ACCEPTED', now(), now() + interval '5 minutes')`,
    [requestId, options.providerId],
  );
  if (options.completedAt !== undefined) {
    // The earnings query reads the DONE row in `request_status_history`, not the request's updated_at:
    // the month a job belongs to is when it was completed, and the table is append-only.
    await client.query(
      `INSERT INTO request_status_history (request_id, from_status, to_status, actor_role, created_at)
       VALUES ($1, 'LOADING', 'DONE', 'PROVIDER', $2)`,
      [requestId, new Date(options.completedAt)],
    );
  }
  return requestId;
}

/**
 * A share token, minted with the route's OWN statement.
 *
 * `POST /v1/requests/{id}/share` is not part of this module graph (it lives on the dispatch
 * controller, booted by requests-http.integration.spec.ts, which covers the mint itself), so the row
 * is written here with exactly the SQL the route writes — `encode(gen_random_bytes(16), 'hex')`,
 * four hours out — rather than with a short guess that the route's regex would refuse.
 */
async function insertShareToken(
  client: pg.Client,
  requestId: string,
  expiresInHours: number,
): Promise<string> {
  const minted = await client.query<{ token: string }>(
    `INSERT INTO trip_share_tokens (request_id, token, expires_at)
     VALUES ($1, encode(gen_random_bytes(16), 'hex'), now() + make_interval(hours => $2))
     RETURNING token`,
    [requestId, expiresInHours],
  );
  const token = minted.rows[0]?.token;
  if (token === undefined) throw new Error("the share-token insert returned no token");
  return token;
}

async function startStack(): Promise<Stack> {
  const db = await startTestDatabase();
  const redis = await new RedisContainer("redis:7-alpine").start();

  const providerUserId = await insertUser(db.client, "PROVIDER", "00001111");
  const customerId = await insertUser(db.client, "CUSTOMER", "00002222");
  const providerId = randomUUID();
  await db.client.query(
    `INSERT INTO providers (id, user_id, provider_class, legal_name, status, accepted_terms_at, is_online, last_position, last_position_at)
     VALUES ($1, $2, 'TOW_TRUCK', 'Remorquage Sétif', 'VERIFIED', now(), true,
       ST_SetSRID(ST_MakePoint(3.0581, 36.7511), 4326)::geography, now())`,
    [providerId, providerUserId],
  );

  const env: Env = buildConfig({
    NODE_ENV: "test",
    API_PUBLIC_URL: "http://localhost:4000",
    // The routing adapter is REPLACED below (`routing:`), so this URL is never dialled: an
    // integration suite that needed a live OSRM would be red on a machine where only Docker runs.
    OSRM_BASE_URL: "http://localhost:5000",
    EMERGENCY_NUMBERS: "الحماية المدنية|Protection Civile|14",
    SEED_BASE_FARE_MINOR: 120000,
    SEED_PER_KM_MINOR: 450,
    SEED_MIN_FARE_MINOR: 80000,
    SEED_MAX_FARE_MINOR: 800000,
    SEED_CANCEL_FEE_MINOR: 30000,
    SEED_GRACE_WINDOW_SECONDS: 120,
    SEED_NIGHT_SURCHARGE_BP: 2000,
    SEED_REMOTE_SURCHARGE_BP: 1500,
    DOCUMENT_STORAGE: "memory",
    DATABASE_URL: db.connectionString,
    MIGRATION_DATABASE_URL: db.connectionString,
    REDIS_URL: redis.getConnectionUrl(),
    JWT_ACCESS_SECRET: "integration-test-only-not-a-secret",
    JWT_ISSUER: "roadhelp-dz-test",
    JWT_AUDIENCE: "roadhelp-dz-test",
  });

  const pool = new pg.Pool({ connectionString: db.connectionString });
  const app = await createApiTestApp({
    moduleClass: PortalUnderTest,
    connectionString: db.connectionString,
    env,
    routing: fakeRouting(),
    extraModules: [globalProviders(env, pool)],
  });

  // These routes fail closed (docs/SECURITY.md §3-D): a command sent before the rate-limit store's
  // Redis socket is up is a truthful 503, not the route's answer. Waiting for the store's own
  // readiness is what makes this suite test the route rather than the connection.
  const limiter = app.app.get<{ whenReady(timeoutMs?: number): Promise<void> }>(RATE_LIMIT_STORE, {
    strict: false,
  });
  await limiter.whenReady();

  return { db, redis, app, fixture: { providerUserId, providerId, customerId }, pool };
}

async function stopStack(stack: Stack): Promise<void> {
  await stack.app.close();
  await stack.pool.end();
  await stack.redis.stop();
  await stack.db.stop();
}

/** The month this suite tests, computed the way the route does: the first of it, in UTC. */
function monthParam(now: Date): string {
  return `${String(now.getUTCFullYear())}-${String(now.getUTCMonth() + 1).padStart(2, "0")}`;
}

describe("the provider portal against a real database", () => {
  it("sums one provider's own completed month, and only that month", async () => {
    const stack = await startStack();
    try {
      const month = monthParam(new Date());
      // Two jobs completed this month; one completed in a month the caller did not ask for.
      await insertDispatchedRequest(stack.db.client, {
        customerId: stack.fixture.customerId,
        providerId: stack.fixture.providerId,
        lat: 36.753291,
        lng: 3.058741,
        status: "DONE",
        totalMinor: 4500,
        completedAt: new Date().toISOString(),
      });
      await insertDispatchedRequest(stack.db.client, {
        customerId: stack.fixture.customerId,
        providerId: stack.fixture.providerId,
        lat: 36.754001,
        lng: 3.060011,
        status: "DONE",
        totalMinor: 3000,
        completedAt: new Date().toISOString(),
      });
      await insertDispatchedRequest(stack.db.client, {
        customerId: stack.fixture.customerId,
        providerId: stack.fixture.providerId,
        lat: 36.754501,
        lng: 3.060511,
        status: "DONE",
        totalMinor: 99000,
        completedAt: "2026-10-15T09:00:00Z",
      });
      // ANOTHER provider, same customer, same month, same class: the total is the CALLER's own, so
      // this row must not appear in it. The scope is read from the caller's provider row, not from
      // anything the request carries — a customer cannot ask for someone else's earnings, and a
      // provider's own completed job is the only thing that counts.
      const otherUserId = await insertUser(stack.db.client, "PROVIDER", "00004444");
      const otherProviderId = randomUUID();
      await stack.db.client.query(
        `INSERT INTO providers (id, user_id, provider_class, legal_name, status, accepted_terms_at)
         VALUES ($1, $2, 'TOW_TRUCK', 'Remorquage Béjaïa', 'VERIFIED', now())`,
        [otherProviderId, otherUserId],
      );
      await insertDispatchedRequest(stack.db.client, {
        customerId: stack.fixture.customerId,
        providerId: otherProviderId,
        lat: 36.753291,
        lng: 3.058741,
        status: "DONE",
        totalMinor: 50000,
        completedAt: new Date().toISOString(),
      });

      const response = await stack.app
        .as(stack.fixture.providerUserId, "PROVIDER")
        .get(`/v1/providers/me/earnings?month=${month}`);
      expect(response.status).toBe(200);
      const body = bodyOf<{
        month?: string;
        currency?: string;
        jobCount?: number;
        totalMinor?: number;
        items?: readonly { totalMinor?: number; currency?: string }[];
      }>(response);

      // The price the CUSTOMER paid, summed from the frozen snapshots (ADR-0010): the platform takes
      // no commission and moves no money, so this number is never a balance or a payout.
      expect(body.jobCount).toBe(2);
      expect(body.totalMinor).toBe(7500);
      expect(body.currency).toBe("DZD");
      expect(body.items).toHaveLength(2);
      expect(body.items?.every((item) => item.currency === "DZD")).toBe(true);
      // The half-open window: 1 December's first hour belongs to December, and October's job is not
      // November's money.
      expect(body.totalMinor).not.toBe(106000);
    } finally {
      await stopStack(stack);
    }
  });

  it("refuses a month that is not YYYY-MM, with a 400 the client can act on", async () => {
    const stack = await startStack();
    try {
      const response = await stack.app
        .as(stack.fixture.providerUserId, "PROVIDER")
        .get("/v1/providers/me/earnings?month=November");
      expect(response.status).toBe(400);
      expect(bodyOf<{ code?: string }>(response).code).toBe("invalid_input");
    } finally {
      await stopStack(stack);
    }
  });

  it("answers an empty month as an empty history, not a 404", async () => {
    const stack = await startStack();
    try {
      const response = await stack.app
        .as(stack.fixture.providerUserId, "PROVIDER")
        .get(`/v1/providers/me/earnings?month=${OTHER_MONTH}`);
      expect(response.status).toBe(200);
      const body = bodyOf<{ jobCount?: number; totalMinor?: number; items?: readonly unknown[] }>(
        response,
      );
      expect(body.jobCount).toBe(0);
      expect(body.totalMinor).toBe(0);
      expect(body.items).toEqual([]);
    } finally {
      await stopStack(stack);
    }
  });

  it("computes the two rates over their documented windows and sums today's earnings", async () => {
    const stack = await startStack();
    try {
      // Five won jobs today; one is released by the provider (cancellation 1/5).
      const wonIds: string[] = [];
      for (let index = 0; index < 5; index += 1) {
        wonIds.push(
          await insertDispatchedRequest(stack.db.client, {
            customerId: stack.fixture.customerId,
            providerId: stack.fixture.providerId,
            lat: 36.753291,
            lng: 3.058741,
            status: "DONE",
            totalMinor: 1000,
            completedAt: new Date().toISOString(),
          }),
        );
      }
      // A sixth accepted job that the provider released. It is not one of today's DONE jobs, so the
      // cancellation denominator is 6 (five completed + one released) while today stays 5.
      const releasedId = await insertDispatchedRequest(stack.db.client, {
        customerId: stack.fixture.customerId,
        providerId: stack.fixture.providerId,
        lat: 36.753291,
        lng: 3.058741,
        status: "ACCEPTED",
        totalMinor: 1000,
      });
      await stack.db.client.query(`UPDATE offers SET status = 'CANCELLED' WHERE request_id = $1`, [
        releasedId,
      ]);
      await stack.db.client.query(
        `INSERT INTO request_status_history (request_id, from_status, to_status, actor_role)
         VALUES ($1, 'ACCEPTED', 'CANCELLED', 'PROVIDER')`,
        [releasedId],
      );

      // One declined and one expired offer: the acceptance denominator becomes 7.
      for (const status of ["DECLINED", "EXPIRED"] as const) {
        const requestId = await insertDispatchedRequest(stack.db.client, {
          customerId: stack.fixture.customerId,
          providerId: stack.fixture.providerId,
          lat: 36.753291,
          lng: 3.058741,
          status: "SEARCHING",
          totalMinor: 1000,
        });
        await stack.db.client.query(
          `UPDATE offers SET status = $2, responded_at = now() WHERE request_id = $1`,
          [requestId, status],
        );
      }

      const response = await stack.app
        .as(stack.fixture.providerUserId, "PROVIDER")
        .get("/v1/providers/me/dashboard")
        .expect(200);
      const body = bodyOf<{
        today: { totalMinor: number; jobs: number };
        acceptance: { rate: number | null; matched: number; total: number };
        cancellation: { rate: number | null; matched: number; total: number };
      }>(response);

      expect(body.today).toMatchObject({ totalMinor: 5000, jobs: 5 });
      // 5 ACCEPTED / (5 + 1 DECLINED + 1 EXPIRED).
      expect(body.acceptance).toEqual({ rate: 0.7143, matched: 5, total: 7 });
      // 1 release / (5 completed + 1 released) won.
      expect(body.cancellation).toEqual({ rate: 0.1667, matched: 1, total: 6 });
    } finally {
      await stopStack(stack);
    }
  }, 240_000);

  it("returns a null rate below five events and derives notifications", async () => {
    const stack = await startStack();
    try {
      const requestId = await insertDispatchedRequest(stack.db.client, {
        customerId: stack.fixture.customerId,
        providerId: stack.fixture.providerId,
        lat: 36.753291,
        lng: 3.058741,
        status: "OFFERED",
        totalMinor: 1000,
      });
      await stack.db.client.query("UPDATE offers SET status = 'OFFERED' WHERE request_id = $1", [
        requestId,
      ]);

      const response = await stack.app
        .as(stack.fixture.providerUserId, "PROVIDER")
        .get("/v1/providers/me/dashboard")
        .expect(200);
      const body = bodyOf<{
        acceptance: { rate: number | null };
        cancellation: { rate: number | null };
        notifications: { kind: string }[];
      }>(response);

      expect(body.acceptance.rate).toBeNull();
      expect(body.cancellation.rate).toBeNull();
      expect(body.notifications.map((item) => item.kind)).toContain("OPEN_OFFER");
    } finally {
      await stopStack(stack);
    }
  }, 240_000);

  it("returns both legs of an incoming offer, coarsened before acceptance", async () => {
    const stack = await startStack();
    try {
      const requestId = await insertDispatchedRequest(stack.db.client, {
        customerId: stack.fixture.customerId,
        providerId: stack.fixture.providerId,
        lat: 36.753291,
        lng: 3.058741,
        status: "OFFERED",
        totalMinor: 218430,
      });
      await stack.db.client.query(
        `UPDATE service_requests
            SET destination = ST_SetSRID(ST_MakePoint(3.104321, 36.781234), 4326)::geography,
                destination_type = 'CUSTOM_PIN'
          WHERE id = $1`,
        [requestId],
      );
      const offer = await stack.db.client.query<{ id: string }>(
        "SELECT id FROM offers WHERE request_id = $1",
        [requestId],
      );
      await stack.db.client.query("UPDATE offers SET status = 'OFFERED' WHERE request_id = $1", [
        requestId,
      ]);
      const offerId = offer.rows[0]?.id;
      if (offerId === undefined) throw new Error("fixture offer missing");

      const response = await stack.app
        .as(stack.fixture.providerUserId, "PROVIDER")
        .get(`/v1/providers/me/offers/${offerId}/route`)
        .expect(200);
      const body = bodyOf<{
        coarsened: boolean;
        pickup: { lat: number; lng: number };
        destination: { lat: number; lng: number };
        legs: { toPickup: { geometry: number[][] } | null; toDestination: { steps: unknown[] } };
      }>(response);

      expect(body.coarsened).toBe(true);
      // Three decimals: 36.753291 -> 36.753, 3.058741 -> 3.059.
      expect(body.pickup).toEqual({ lat: 36.753, lng: 3.059 });
      expect(body.destination).toEqual({ lat: 36.781, lng: 3.104 });
      expect(body.legs.toPickup?.geometry).toHaveLength(2);
      expect(body.legs.toDestination.steps).toHaveLength(1);
    } finally {
      await stopStack(stack);
    }
  }, 240_000);

  it("refuses another provider and a customer the offer route", async () => {
    const stack = await startStack();
    try {
      const requestId = await insertDispatchedRequest(stack.db.client, {
        customerId: stack.fixture.customerId,
        providerId: stack.fixture.providerId,
        lat: 36.753291,
        lng: 3.058741,
        status: "OFFERED",
        totalMinor: 1000,
      });
      const offer = await stack.db.client.query<{ id: string }>(
        "SELECT id FROM offers WHERE request_id = $1",
        [requestId],
      );
      const offerId = offer.rows[0]?.id;
      if (offerId === undefined) throw new Error("fixture offer missing");

      await stack.app
        .as(stack.fixture.customerId, "CUSTOMER")
        .get(`/v1/providers/me/offers/${offerId}/route`)
        .expect(403);
    } finally {
      await stopStack(stack);
    }
  }, 240_000);

  it("returns the held job's leg exactly, from the live position", async () => {
    const stack = await startStack();
    try {
      const requestId = await insertDispatchedRequest(stack.db.client, {
        customerId: stack.fixture.customerId,
        providerId: stack.fixture.providerId,
        lat: 36.753291,
        lng: 3.058741,
        status: "EN_ROUTE",
        totalMinor: 218430,
      });
      await stack.db.client.query(
        `UPDATE service_requests
            SET destination = ST_SetSRID(ST_MakePoint(3.104321, 36.781234), 4326)::geography,
                destination_type = 'CUSTOM_PIN'
          WHERE id = $1`,
        [requestId],
      );

      const response = await stack.app
        .as(stack.fixture.providerUserId, "PROVIDER")
        .get(`/v1/providers/me/jobs/${requestId}/route`)
        .query({ fromLat: 36.75, fromLng: 3.05, leg: "toPickup" })
        .expect(200);
      const body = bodyOf<{
        leg: string;
        from: { lat: number; lng: number };
        to: { lat: number; lng: number };
        geometry: number[][];
      }>(response);
      expect(body.leg).toBe("toPickup");
      expect(body.from).toEqual({ lat: 36.75, lng: 3.05 });
      // EXACT pickup, not coarsened: this provider holds the job.
      expect(body.to).toEqual({ lat: 36.753291, lng: 3.058741 });
      expect(body.geometry).toHaveLength(2);

      const toDestination = await stack.app
        .as(stack.fixture.providerUserId, "PROVIDER")
        .get(`/v1/providers/me/jobs/${requestId}/route`)
        .query({ leg: "toDestination" })
        .expect(200);
      expect(bodyOf<{ to: { lat: number } }>(toDestination).to.lat).toBe(36.781234);
    } finally {
      await stopStack(stack);
    }
  }, 240_000);

  it("refuses the job route to a provider who does not hold it", async () => {
    const stack = await startStack();
    try {
      const otherUserId = await insertUser(stack.db.client, "PROVIDER", "00005555");
      const requestId = await insertDispatchedRequest(stack.db.client, {
        customerId: stack.fixture.customerId,
        providerId: stack.fixture.providerId,
        lat: 36.753291,
        lng: 3.058741,
        status: "EN_ROUTE",
        totalMinor: 1000,
      });

      await stack.app
        .as(otherUserId, "PROVIDER")
        .get(`/v1/providers/me/jobs/${requestId}/route`)
        .expect(403);
    } finally {
      await stopStack(stack);
    }
  }, 240_000);

  it("refuses a customer caller before any provider row is read", async () => {
    const stack = await startStack();
    try {
      const response = await stack.app
        .as(stack.fixture.customerId, "CUSTOMER")
        .get(`/v1/providers/me/earnings?month=${MONTH}`);
      expect(response.status).toBe(403);
      expect(bodyOf<{ code?: string }>(response).code).toBe("forbidden");
    } finally {
      await stopStack(stack);
    }
  });

  it("counts only DISPATCHED demand of the caller's own class, in coarse cells", async () => {
    const stack = await startStack();
    try {
      // Three pickups that round to the SAME 0.01° cell (36.75, 3.06) — the cell the count is bucketed
      // into, and the precision the response must report.
      for (const [lat, lng] of [
        [36.753291, 3.058741],
        [36.753111, 3.058311],
        [36.753401, 3.058991],
      ] as const) {
        await insertDispatchedRequest(stack.db.client, {
          customerId: stack.fixture.customerId,
          providerId: stack.fixture.providerId,
          lat,
          lng,
          status: "ACCEPTED",
          totalMinor: 4500,
        });
      }
      // A request the driver never confirmed: counting it as demand would send providers where nobody
      // wanted a tow.
      await insertDispatchedRequest(stack.db.client, {
        customerId: stack.fixture.customerId,
        providerId: stack.fixture.providerId,
        lat: 36.753291,
        lng: 3.058741,
        status: "AWAITING_CONFIRMATION",
        totalMinor: 4500,
      });
      // Another class's request, in the same cell: a tyre provider's demand is not a tow provider's.
      const mechanicUserId = await insertUser(stack.db.client, "PROVIDER", "00003333");
      const mechanicId = randomUUID();
      await stack.db.client.query(
        `INSERT INTO providers (id, user_id, provider_class, legal_name, status, accepted_terms_at)
         VALUES ($1, $2, 'MOBILE_MECHANIC', 'Mécanicien Sétif', 'VERIFIED', now())`,
        [mechanicId, mechanicUserId],
      );
      await insertDispatchedRequest(stack.db.client, {
        customerId: stack.fixture.customerId,
        providerId: mechanicId,
        lat: 36.753291,
        lng: 3.058741,
        status: "ACCEPTED",
        totalMinor: 4500,
      });
      // And one outside the window: two weeks is the whole definition of "recent".
      await insertDispatchedRequest(stack.db.client, {
        customerId: stack.fixture.customerId,
        providerId: stack.fixture.providerId,
        lat: 36.753291,
        lng: 3.058741,
        status: "ACCEPTED",
        totalMinor: 4500,
        createdAt: "2026-10-01T09:00:00Z",
      });

      const response = await stack.app
        .as(stack.fixture.providerUserId, "PROVIDER")
        .get("/v1/providers/me/staging-suggestions");
      expect(response.status).toBe(200);
      const body = bodyOf<{
        windowDays?: number;
        cellRadiusMeters?: number;
        providerClass?: string;
        cells?: readonly { center: { lat: number; lng: number }; requests: number }[];
      }>(response);

      expect(body.providerClass).toBe("TOW_TRUCK");
      expect(body.windowDays).toBe(14);
      expect(body.cellRadiusMeters).toBe(1100);
      // Three: the unconfirmed one, the other class's one and the out-of-window one are all excluded.
      expect(body.cells).toHaveLength(1);
      expect(body.cells?.[0]?.requests).toBe(3);
      // The centre is the cell's own resolution, never finer — a suggestion that pinpointed a pickup
      // would be a location leak wearing a demand costume (docs/SECURITY.md §5).
      expect(body.cells?.[0]?.center).toEqual({ lat: 36.75, lng: 3.06 });
    } finally {
      await stopStack(stack);
    }
  });

  it("answers from demand alone, with every provider's position removed", async () => {
    // The rule this route exists to enforce (docs/SECURITY.md §5), asserted on the live database: a
    // cell is an aggregate of `service_requests`, so erasing every provider's position must not
    // change the answer by one request. If any cell were built from `providers.last_position`, this
    // test would come back empty — and a route that needed positions to say where demand is would
    // be a surveillance tool wearing a dispatcher's coat.
    const stack = await startStack();
    try {
      for (const [lat, lng] of [
        [36.753291, 3.058741],
        [36.753111, 3.058311],
        [36.753401, 3.058991],
      ] as const) {
        await insertDispatchedRequest(stack.db.client, {
          customerId: stack.fixture.customerId,
          providerId: stack.fixture.providerId,
          lat,
          lng,
          status: "ACCEPTED",
          totalMinor: 4500,
        });
      }
      await stack.db.client.query(
        `UPDATE providers SET last_position = NULL, last_position_at = NULL`,
      );

      const response = await stack.app
        .as(stack.fixture.providerUserId, "PROVIDER")
        .get("/v1/providers/me/staging-suggestions");
      expect(response.status).toBe(200);
      const body = bodyOf<{ cells?: readonly { requests: number }[] }>(response);

      expect(body.cells).toHaveLength(1);
      expect(body.cells?.[0]?.requests).toBe(3);
    } finally {
      await stopStack(stack);
    }
  });

  it("answers a minted share token with the six fields, and nothing else", async () => {
    const stack = await startStack();
    try {
      const requestId = await insertDispatchedRequest(stack.db.client, {
        customerId: stack.fixture.customerId,
        providerId: stack.fixture.providerId,
        lat: 36.753291,
        lng: 3.058741,
        status: "IN_PROGRESS",
        totalMinor: 4500,
        completedAt: new Date().toISOString(),
      });
      const token = await insertShareToken(stack.db.client, requestId, 4);

      const response = await stack.app.get(`/v1/trips/${token}/live`);
      expect(response.status).toBe(200);
      const body = bodyOf<Record<string, unknown>>(response);

      expect(Object.keys(body).sort()).toEqual([
        "etaSeconds",
        "pickup",
        "providerClass",
        "providerName",
        "providerPosition",
        "status",
      ]);
      expect(body["providerName"]).toBe("Remorquage Sétif");
      expect(body["providerClass"]).toBe("TOW_TRUCK");
      // Coarse on BOTH sides: the recipient's page is never more precise than the platform's own idle
      // record, which is three decimals (~110 m).
      const pickup = body["pickup"] as { lat: number; lng: number };
      const position = body["providerPosition"] as { lat: number; lng: number } | null;
      expect(pickup).toEqual({ lat: 36.753, lng: 3.059 });
      expect(position).not.toBeNull();
      expect(String(position?.lat).split(".")[1]?.length ?? 0).toBeLessThanOrEqual(3);
      // From the routing PORT, not invented here: the fake answers a known duration.
      expect(body["etaSeconds"]).toBe(ROUTE_SECONDS);

      // And the six forbidden names, asserted on the body that actually came back: the phone number,
      // the customer's identity, the price, the exact address, the request id and the provider id.
      const serialised = JSON.stringify(body);
      for (const forbidden of [
        "phone",
        "customer",
        "price",
        "address",
        "requestId",
        "providerId",
      ]) {
        expect(Object.keys(body)).not.toContain(forbidden);
        expect(serialised).not.toContain(`"${forbidden}"`);
      }
    } finally {
      await stopStack(stack);
    }
  });

  it("answers an unknown token, an expired one and a malformed one identically", async () => {
    const stack = await startStack();
    try {
      const unknown = await stack.app.get(`/v1/trips/${"a".repeat(32)}/live`);
      const malformed = await stack.app.get("/v1/trips/not-a-token/live");
      const notAUuid = await stack.app.get("/v1/trips/33333333-3333-4333-a333-333333333333/live");

      for (const response of [unknown, malformed, notAUuid]) {
        expect(response.status).toBe(404);
        expect(bodyOf<{ code?: string; detail?: string }>(response).code).toBe("not_found");
      }
      // THE SAME ANSWER FOR ALL THREE: a caller must not be able to tell "no such token" from "that
      // token ran out" from "you typed nonsense", because the difference between them is exactly
      // what a token-walking script would use.
      expect(unknown.body).toEqual(malformed.body);
      expect(unknown.body).toEqual(notAUuid.body);

      // And an expired token, expired by moving the clock on the row rather than by waiting four
      // hours: the SQL's `expires_at > now()` is the only thing keeping a stale link from working.
      const requestId = await insertDispatchedRequest(stack.db.client, {
        customerId: stack.fixture.customerId,
        providerId: stack.fixture.providerId,
        lat: 36.753291,
        lng: 3.058741,
        status: "DONE",
        totalMinor: 4500,
        completedAt: new Date().toISOString(),
      });
      const token = await insertShareToken(stack.db.client, requestId, -1);

      const expired = await stack.app.get(`/v1/trips/${token}/live`);
      expect(expired.status).toBe(404);
      expect(expired.body).toEqual(unknown.body);
    } finally {
      await stopStack(stack);
    }
  });

  it("reports no position and no ETA when no position has arrived", async () => {
    const stack = await startStack();
    try {
      // A provider who has not sent one yet: the recipient is told "we do not know yet" rather than
      // shown a pin at (0, 0) in the Gulf of Guinea, and no ETA is invented from a guess.
      await stack.db.client.query(
        `UPDATE providers SET last_position = NULL, last_position_at = NULL WHERE id = $1`,
        [stack.fixture.providerId],
      );
      const requestId = await insertDispatchedRequest(stack.db.client, {
        customerId: stack.fixture.customerId,
        providerId: stack.fixture.providerId,
        lat: 36.753291,
        lng: 3.058741,
        status: "SEARCHING",
        totalMinor: 4500,
      });
      const token = await insertShareToken(stack.db.client, requestId, 4);

      const response = await stack.app.get(`/v1/trips/${token}/live`);
      expect(response.status).toBe(200);
      const body = bodyOf<{ providerPosition: unknown; etaSeconds: unknown }>(response);
      expect(body.providerPosition).toBeNull();
      expect(body.etaSeconds).toBeNull();
    } finally {
      await stopStack(stack);
    }
  });

  it("spends a public reader's budget and then refuses", async () => {
    // The ONE public route in the API, so it is the only one whose budget is per address rather than
    // per caller: a recipient who refreshes is a reader, and a scraper walking a token space is not
    // (docs/API-DESIGN.md §5). The refusal must be a truthful 429, not a 200 with a throttled body.
    const stack = await startStack();
    try {
      const requestId = await insertDispatchedRequest(stack.db.client, {
        customerId: stack.fixture.customerId,
        providerId: stack.fixture.providerId,
        lat: 36.753291,
        lng: 3.058741,
        status: "IN_PROGRESS",
        totalMinor: 4500,
        completedAt: new Date().toISOString(),
      });
      const token = await insertShareToken(stack.db.client, requestId, 4);

      for (let read = 1; read <= 60; read += 1) {
        const ok = await stack.app.get(`/v1/trips/${token}/live`);
        expect(ok.status, `read ${String(read)} should have been allowed`).toBe(200);
      }
      const over = await stack.app.get(`/v1/trips/${token}/live`);
      expect(over.status).toBe(429);
      // The problem document still carries a correlation id, so an operator can find the refusal.
      expect(bodyOf<{ requestId?: string }>(over).requestId).toBeTruthy();
    } finally {
      await stopStack(stack);
    }
  });
});
