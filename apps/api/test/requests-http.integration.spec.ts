/**
 * The request routes, over HTTP, against a real PostgreSQL with every migration applied.
 *
 * WHY THIS FILE EXISTS: `POST /v1/requests` was exercised by no HTTP test at all, and when the
 * running database was finally brought up to date with migration 009 the route died on the first
 * request —
 *
 *     error: column "destination_type" is of type destination_type but expression is of type text
 *
 * — because the INSERT wrote a bare string into an enum column. The service-level tests inserted
 * their requests with plain SQL and never went through the route, so the bug had nowhere to surface.
 * This suite is where it does: it boots the real module graph over a testcontainer that has ALL the
 * migrations, so "the enum cast is missing" is a red test rather than a 500 in production.
 *
 * The price is the other assertion that only works here: the number must come from the tariff the
 * database holds, computed server-side, and the client cannot influence it (AGENTS.md §6).
 */

import { describe, expect, it } from "vitest";
import { Global, Module, type Type } from "@nestjs/common";
import { randomUUID } from "node:crypto";
import pg from "pg";
import { RedisContainer, type StartedRedisContainer } from "@testcontainers/redis";
import { DispatchModule } from "../src/dispatch/dispatch.module.js";
import { ENV_TOKEN, PG_POOL } from "../src/app.tokens.js";
import { NoDeliveryAdapter } from "../src/auth/delivery.adapter.js";
import { OTP_DELIVERY } from "../src/auth/auth.tokens.js";
import { PostgresTariffStore } from "../src/tariff/tariff-store.js";
import { RATE_LIMIT_STORE } from "../src/auth/auth.tokens.js";
import { DISPATCH_QUEUE } from "../src/dispatch/tokens.js";
import { CLOCK_PROVIDER, TARIFF_STORE_PROVIDER } from "../src/tariff/tokens.js";
import { systemClock } from "@roadhelp/shared";
import { buildConfig } from "../src/config/env.schema.js";
import type { Env } from "../src/config/env.schema.js";
import { startTestDatabase, type TestDatabase } from "./postgis-container.js";
import { bodyOf, createApiTestApp, type TestApp } from "./nest-test-app.js";

/** A user the routes can act as, created the way the auth guard's world looks. */
async function insertCustomer(client: pg.Client): Promise<string> {
  const id = randomUUID();
  await client.query(
    `INSERT INTO users (id, phone_e164, role, status, locale, consent_given_at, consent_version)
     VALUES ($1, $2, 'CUSTOMER', 'ACTIVE', 'ar', now(), 'integration')`,
    [id, `+2135551${String(Math.floor(Math.random() * 90_000) + 10_000)}`],
  );
  return id;
}

interface Stack {
  readonly db: TestDatabase;
  readonly redis: StartedRedisContainer;
  readonly app: TestApp;
  readonly customerId: string;
  /** The pool the graph's routes write through, closed with the stack. */
  readonly pool: pg.Pool;
}

/**
 * The global providers `AppModule` normally supplies.
 *
 * `DispatchModule` imports `AuthModule`, and `AuthModule`'s `TokenService` injects `ENV`: booting the
 * dispatch module alone fails at boot with "Nest can't resolve dependencies". `AppModule` is the
 * module that provides both tokens as GLOBAL, so a spec that wants the dispatch graph without the
 * production auth guard registers its own global module carrying them — with the testcontainer's
 * values, not the process's environment.
 *
 * The class is built per stack rather than declared once, because those values differ per container
 * and a module decorator is evaluated where it is written.
 */
function globalProviders(env: Env, pool: pg.Pool): Type<unknown> {
  @Global()
  @Module({
    providers: [
      { provide: ENV_TOKEN, useValue: env },
      { provide: PG_POOL, useValue: pool },
      // The real clock: the cancellation fee rules are a function of the confirmation timestamp, and
      // a fake one would make the grace-window assertion meaningless.
      { provide: CLOCK_PROVIDER, useValue: systemClock },
      // The database tariff store, for the same reason: a price must be replayable from the row its
      // snapshot points at (ADR-0010), so the store under test is the one production uses.
      { provide: TARIFF_STORE_PROVIDER, useValue: new PostgresTariffStore(pool) },
      // How a code reaches a user is not this suite's subject, and a fake delivery would be a fake
      // success path (AGENTS.md §2.2). The adapter that REFUSES is the honest one: no test here asks
      // for a code, and one that ever does fails loudly instead of pretending to send one.
      { provide: OTP_DELIVERY, useValue: new NoDeliveryAdapter() },
    ],
    exports: [ENV_TOKEN, PG_POOL, CLOCK_PROVIDER, TARIFF_STORE_PROVIDER, OTP_DELIVERY],
  })
  class Globals {}
  return Globals;
}

/**
 * The whole dispatch HTTP surface against one testcontainer of each.
 *
 * A PostGIS container alone is not enough: the dispatch module's queue is BullMQ-backed, so Redis
 * comes up too. Without it the confirm route would fail on a connection rather than on the behaviour
 * under test — and a suite that fails for the environment's reason is a suite nobody trusts.
 */
async function startStack(): Promise<Stack> {
  const db = await startTestDatabase();
  const redis = await new RedisContainer("redis:7-alpine").start();
  const customerId = await insertCustomer(db.client);

  const env: Env = buildConfig({
    NODE_ENV: "test",
    API_PUBLIC_URL: "http://localhost:4000",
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
    // The pool the routes write through points at the testcontainer.
    DATABASE_URL: db.connectionString,
    MIGRATION_DATABASE_URL: db.connectionString,
    REDIS_URL: redis.getConnectionUrl(),
    JWT_ACCESS_SECRET: "integration-test-only-not-a-secret",
    JWT_ISSUER: "roadhelp-dz-test",
    JWT_AUDIENCE: "roadhelp-dz-test",
  });

  const pool = new pg.Pool({ connectionString: db.connectionString });
  const app = await createApiTestApp({
    moduleClass: DispatchModule,
    connectionString: db.connectionString,
    env,
    extraModules: [globalProviders(env, pool)],
  });

  // The dispatch routes are rate-limited, and the limiter FAILS CLOSED (docs/SECURITY.md §3-D): a
  // command sent before its Redis socket is up is refused rather than queued, so the first request
  // of a test can otherwise get a truthful 503 instead of the route's answer. Waiting for the store's
  // own readiness is what makes this suite test the route rather than the connection.
  const limiter = app.app.get<{ whenReady(timeoutMs?: number): Promise<void> }>(RATE_LIMIT_STORE, {
    strict: false,
  });
  await limiter.whenReady();
  // And the queue, for the same reason: `confirm` enqueues a dispatch round, and a command sent
  // before its socket is up is refused rather than queued.
  const queue = app.app.get<{ whenReady(timeoutMs?: number): Promise<void> }>(DISPATCH_QUEUE, {
    strict: false,
  });
  await queue.whenReady();

  return { db, redis, app, customerId, pool };
}

/** Stop the stack in the order that leaves no socket behind. */
async function stopStack(stack: Stack): Promise<void> {
  await stack.app.close();
  await stack.pool.end();
  await stack.redis.stop();
  await stack.db.stop();
}

/**
 * A plain service call, for a location inside the launch region.
 *
 * The idempotency key is minted here the way the client mints it on the device: a request created
 * without one is refused, because a retry would otherwise be able to send two providers to one car.
 */
async function createServiceCall(stack: Stack, problemType = "FLAT_TYRE"): Promise<string> {
  const created = await stack.app
    .as(stack.customerId, "CUSTOMER")
    .post("/v1/requests")
    .set("idempotency-key", randomUUID())
    .send({
      problemType,
      vehicleClass: "CITADINE",
      pickup: { lat: 36.19, lng: 5.41 },
      pickupManual: true,
    });
  expect(created.status).toBe(201);
  return bodyOf<{ id: string }>(created).id;
}

describe("the request routes against a real database", () => {
  it("creates a request at the tariff's price, with the migration 009 enum column written", async () => {
    // The regression this suite was written for: the INSERT into `service_requests` casts its
    // `destination_type` to the enum. A testcontainer applies every migration, so this is the first
    // place a missing cast shows up as a failed assertion instead of a 500 in production.
    const stack = await startStack();
    try {
      const id = await createServiceCall(stack);

      const stored = await stack.db.client.query<{ destination_type: string; wilaya: string }>(
        "SELECT destination_type, wilaya FROM service_requests WHERE id = $1",
        [id],
      );
      expect(stored.rows[0]?.destination_type).toBe("NONE");
      expect(stored.rows[0]?.wilaya).toBe("19");
    } finally {
      await stopStack(stack);
    }
  });

  it("refuses a price the client tries to supply", async () => {
    const stack = await startStack();
    try {
      const response = await stack.app
        .as(stack.customerId, "CUSTOMER")
        .post("/v1/requests")
        .set("idempotency-key", randomUUID())
        .send({
          problemType: "FLAT_TYRE",
          vehicleClass: "CITADINE",
          pickup: { lat: 36.19, lng: 5.41 },
          price: 100,
        });
      // REFUSED, not stripped. The boundary used to discard the unknown `price` and answer 201, which
      // read as "the platform tolerated it"; the strict boundary now rejects the whole body with the
      // documented `invalid_input` (docs/SECURITY.md §3-T, AGENTS.md §2.7). A client that cannot send
      // a price cannot hope one reaches the tariff engine.
      expect(response.status).toBe(400);
      expect(bodyOf<{ code?: string }>(response).code).toBe("invalid_input");

      // And the same journey WITHOUT the price is priced by the server, from the tariff the database
      // holds — the number the driver confirms is never the one they typed.
      const clean = await stack.app
        .as(stack.customerId, "CUSTOMER")
        .post("/v1/requests")
        .set("idempotency-key", randomUUID())
        .send({
          problemType: "FLAT_TYRE",
          vehicleClass: "CITADINE",
          pickup: { lat: 36.19, lng: 5.41 },
        });
      expect(clean.status).toBe(201);
      expect(bodyOf<{ price?: { totalMinor?: number } }>(clean).price?.totalMinor).toBeGreaterThan(
        100,
      );

      // The frozen snapshot now carries the engine's breakdown, so the provider card can explain
      // "base + km × trip km + surcharges" instead of showing a number nobody can audit. This asserts
      // the breakdown is CONSISTENT with the engine's own result, not a second calculation.
      const priced = bodyOf<{
        price?: {
          totalMinor?: number;
          distanceMeters?: number;
          breakdown?: {
            baseFareMinor?: number;
            distanceFareMinor?: number;
            billableKm?: number;
            subtotalMinor?: number;
            tariffVersion?: number;
          };
        };
      }>(clean).price;
      const breakdown = priced?.breakdown;
      expect(breakdown).toBeDefined();
      // This request has no destination, so the priced distance is 0 and the engine's billable km is
      // 0 (the minimum fare covers it). The assertion mirrors the engine's ceil rule, not a second one.
      expect(breakdown?.billableKm).toBe(Math.ceil((priced?.distanceMeters ?? 0) / 1000));
      expect((breakdown?.baseFareMinor ?? 0) + (breakdown?.distanceFareMinor ?? 0)).toBe(
        breakdown?.subtotalMinor,
      );
      expect(breakdown?.tariffVersion).toBeGreaterThan(0);

      // The POST response and the DATABASE used to disagree: the response carried the full quote
      // while the insert rebuilt a three-field object and dropped `breakdown`/`capApplied`. The
      // provider card reads the stored snapshot, so this read is the assertion that matters.
      const createdId = bodyOf<{ id?: string }>(clean).id;
      expect(createdId).toBeTypeOf("string");
      const storedRead = await stack.app
        .as(stack.customerId, "CUSTOMER")
        .get(`/v1/requests/${String(createdId)}`)
        .expect(200);
      const storedPrice = bodyOf<{
        price?: { breakdown?: { baseFareMinor?: number; billableKm?: number } | null };
      }>(storedRead).price;
      expect(storedPrice?.breakdown).toBeDefined();
      expect(storedPrice?.breakdown?.billableKm).toBe(breakdown?.billableKm);
      expect(storedPrice?.breakdown?.baseFareMinor).toBe(breakdown?.baseFareMinor);
    } finally {
      await stopStack(stack);
    }
  });

  it("reads a request back with its timeline and its cancellation rules", async () => {
    const stack = await startStack();
    try {
      const id = await createServiceCall(stack, "BATTERY_DEAD");

      const read = await stack.app.as(stack.customerId, "CUSTOMER").get(`/v1/requests/${id}`);
      expect(read.status).toBe(200);
      const body = bodyOf<{
        timeline?: readonly { to: string }[];
        cancellation?: { policy: string };
      }>(read);
      expect((body.timeline ?? []).length).toBeGreaterThan(0);
      // Before confirmation there is nothing to charge for, and the customer is told so.
      expect(body.cancellation?.policy).toBe("free_before_confirm");
    } finally {
      await stopStack(stack);
    }
  });

  it("cancels a request and reports what the cancellation costs", async () => {
    const stack = await startStack();
    try {
      const id = await createServiceCall(stack, "LOCKED_OUT");
      const confirmed = await stack.app
        .as(stack.customerId, "CUSTOMER")
        .post(`/v1/requests/${id}/confirm`)
        .send();
      // 200, not Nest's 201 POST default: a confirm moves a request that already exists, it creates
      // nothing (docs/API-DESIGN.md §3). Asserting the framework's default instead would pass
      // against a route that answers the wrong status to every partner reading the contract.
      expect(confirmed.status).toBe(200);
      expect(bodyOf<{ status?: string }>(confirmed).status).toBe("SEARCHING");
      // And the status the database holds, read directly rather than through the response.
      const row = await stack.db.client.query<{ status: string; confirmed_at: Date | null }>(
        "SELECT status, confirmed_at FROM service_requests WHERE id = $1",
        [id],
      );
      expect(row.rows[0]?.status).toBe("SEARCHING");
      expect(row.rows[0]?.confirmed_at).not.toBeNull();

      // Inside the grace window the tariff's rule is "free", and the response says so — the rules
      // the client shows are the server's (docs/API-DESIGN.md §3).
      const cancelled = await stack.app
        .as(stack.customerId, "CUSTOMER")
        .post(`/v1/requests/${id}/cancel`)
        .send({ reason: "NO_LONGER_NEEDED" });
      // 200 for the same reason: a cancellation moves a request, it creates nothing. The second
      // cancel below answers with the SAME status, because idempotence is the documented behaviour
      // rather than a 409 that reads as "it went wrong".
      expect(cancelled.status).toBe(200);
      const body = bodyOf<{
        status?: string;
        cancellation?: { policy: string; feeMinor: number };
      }>(cancelled);
      expect(body.status).toBe("CANCELLED");
      expect(body.cancellation?.policy).toBe("free_within_grace_window");
      expect(body.cancellation?.feeMinor).toBe(0);

      // Cancelling twice is the same answer, not a second charge: the same 200 and the same rules,
      // because the request is already CANCELLED and the fee is a function of its own timestamp.
      const again = await stack.app
        .as(stack.customerId, "CUSTOMER")
        .post(`/v1/requests/${id}/cancel`)
        .send({ reason: "NO_LONGER_NEEDED" });
      expect(again.status).toBe(200);
      expect(bodyOf<{ cancellation?: { feeMinor: number } }>(again).cancellation?.feeMinor).toBe(0);
    } finally {
      await stopStack(stack);
    }
  });

  it("refuses to rate a request that is not finished, and accepts one that is", async () => {
    const stack = await startStack();
    try {
      const id = await createServiceCall(stack, "OUT_OF_FUEL");

      // A rating is a statement about a job that happened. A request still waiting to be confirmed
      // is not one, and the route refuses rather than storing an opinion about a service that was
      // never delivered.
      const tooEarly = await stack.app
        .as(stack.customerId, "CUSTOMER")
        .post(`/v1/requests/${id}/rating`)
        .send({ stars: 5 });
      expect(tooEarly.status).toBeGreaterThanOrEqual(400);
      expect(tooEarly.status).toBeLessThan(500);

      const before = await stack.db.client.query<{ count: string }>(
        "SELECT count(*) FROM request_ratings WHERE request_id = $1",
        [id],
      );
      expect(Number(before.rows[0]?.count)).toBe(0);

      // Walking the request to DONE one LEGAL transition at a time. Migration 007 puts the
      // transition table in a database trigger, so the same rules the engine enforces are enforced
      // here too: a direct jump from DRAFT to SEARCHING is refused by PostgreSQL, not by TypeScript.
      for (const status of [
        "PENDING_PRICING",
        "AWAITING_CONFIRMATION",
        "SEARCHING",
        "OFFERED",
        "ACCEPTED",
        "EN_ROUTE",
        "ARRIVED",
        "IN_PROGRESS",
        "DONE",
      ]) {
        await stack.db.client.query("UPDATE service_requests SET status = $1 WHERE id = $2", [
          status,
          id,
        ]);
      }

      const rated = await stack.app
        .as(stack.customerId, "CUSTOMER")
        .post(`/v1/requests/${id}/rating`)
        .send({ stars: 4, report: "arrived quickly" });
      expect(rated.status).toBe(201);
      const saved = await stack.db.client.query<{ stars: number; report: string }>(
        "SELECT stars, report FROM request_ratings WHERE request_id = $1",
        [id],
      );
      expect(saved.rows[0]?.stars).toBe(4);
      expect(saved.rows[0]?.report).toBe("arrived quickly");
    } finally {
      await stopStack(stack);
    }
  });

  it("walks a whole job through the provider routes, against real PostgreSQL", async () => {
    // The lifecycle over HTTP: confirm → offer → accept → position → EN_ROUTE → ARRIVED →
    // IN_PROGRESS → DONE → rating. This is the coverage that caught `r.status = ANY($2::text[])`:
    // the unit tests for the provider controller use a fake pool that answers any query, so an
    // enum-vs-text mismatch (a 500 in production) is invisible to them. A testcontainer with every
    // migration applied is not.
    const stack = await startStack();
    try {
      const providerUserId = randomUUID();
      await stack.db.client.query(
        `INSERT INTO users (id, phone_e164, role, status, locale, consent_given_at, consent_version)
         VALUES ($1, '+213555100099', 'PROVIDER', 'ACTIVE', 'fr', now(), 'integration')`,
        [providerUserId],
      );
      const providerId = randomUUID();
      await stack.db.client.query(
        `INSERT INTO providers (id, user_id, provider_class, legal_name, status, accepted_terms_at, is_online, last_position)
         VALUES ($1, $2, 'VULCANISATEUR', 'Vulcanisateur Sétif', 'VERIFIED', now(), true,
           ST_SetSRID(ST_MakePoint(5.41, 36.19), 4326)::geography)`,
        [providerId, providerUserId],
      );
      await stack.db.client.query(
        `INSERT INTO provider_capabilities (provider_id, service_type, vehicle_class)
         VALUES ($1, 'TYRE_CHANGE', 'CITADINE')`,
        [providerId],
      );

      const id = await createServiceCall(stack);
      const confirmed = await stack.app
        .as(stack.customerId, "CUSTOMER")
        .post(`/v1/requests/${id}/confirm`)
        .send();
      expect(confirmed.status).toBe(200);

      // The dispatch round is the worker's job (there is no worker here), so the offer it would have
      // created is inserted directly — the same row, through the same constraints.
      const priced = await stack.db.client.query<{ reference: number }>(
        `SELECT (price_snapshot->>'totalMinor')::int AS reference FROM service_requests WHERE id = $1`,
        [id],
      );
      const reference = Number(priced.rows[0]?.reference);
      const offerId = randomUUID();
      await stack.db.client.query(
        `INSERT INTO offers
           (id, request_id, provider_id, rank, status, expires_at, distance_m, eta_s,
            reference_price_minor, range_min_minor, range_max_minor, service_type)
         VALUES ($1, $2, $3, 1, 'OFFERED', now() + interval '5 minutes', 1200, 300,
                 $4, $5, $6, 'TYRE_CHANGE')`,
        [offerId, id, providerId, reference, Math.ceil(reference * 0.8), reference],
      );
      // SEARCHING -> OFFERED is the legal transition `runRound` makes when it creates offers.
      await stack.db.client.query("UPDATE service_requests SET status = 'OFFERED' WHERE id = $1", [
        id,
      ]);

      const provider = stack.app.as(providerUserId, "PROVIDER");

      // ADR-0017: the provider answers with the reference, and the CUSTOMER selects before the job
      // becomes theirs. The old `/accept` route is deliberately gone.
      const answered = await provider.post(`/v1/offers/${offerId}/accept-reference`).send();
      expect(answered.status).toBe(200);
      const proposalId = bodyOf<{ proposal: { proposalId: string } }>(answered).proposal.proposalId;
      const selected = await stack.app
        .as(stack.customerId, "CUSTOMER")
        .post(`/v1/requests/${id}/proposals/${proposalId}/select`)
        .set("idempotency-key", randomUUID())
        .send();
      expect(selected.status).toBe(200);
      const acceptedBody = bodyOf<{ status?: string }>(selected);
      expect(acceptedBody.status).toBe("ACCEPTED");

      // The position route reads whether the provider HOLDS a job, which is the enum comparison.
      const moved = await provider
        .post("/v1/providers/me/location")
        .send({ lat: 36.19, lng: 5.41 });
      expect(moved.status).toBe(200);
      expect(bodyOf<{ broadcastingTo?: unknown }>(moved).broadcastingTo).toBe(id);

      // ACCEPTED -> EN_ROUTE first: ARRIVED is only legal from EN_ROUTE in the state machine.
      const enRoute = await provider
        .post(`/v1/providers/me/jobs/${id}/status`)
        .send({ status: "EN_ROUTE" });
      expect(enRoute.status, JSON.stringify(enRoute.body)).toBe(200);

      // ARRIVAL IS VALIDATED AGAINST THE STORED POSITION. Move the provider ~300 m away: the
      // automatic radius (150 m) refuses, the manual fallback (500 m) accepts and writes an audit row.
      await stack.db.client.query(
        `UPDATE providers SET last_position = ST_SetSRID(ST_MakePoint(5.41, 36.1927), 4326)::geography
          WHERE id = $1`,
        [providerId],
      );
      const tooFar = await provider
        .post(`/v1/providers/me/jobs/${id}/status`)
        .send({ status: "ARRIVED" });
      expect(tooFar.status).toBe(409);
      expect(bodyOf<{ details?: { reason?: string } }>(tooFar).details?.reason).toBe(
        "arrival_too_far",
      );

      const manual = await provider
        .post(`/v1/providers/me/jobs/${id}/status`)
        .send({ status: "ARRIVED", manual: true });
      expect(manual.status, JSON.stringify(manual.body)).toBe(200);
      const audit = await stack.db.client.query<{ count: string }>(
        `SELECT count(*) FROM audit_log
          WHERE entity_id = $1 AND action = 'provider.arrival.manual'`,
        [id],
      );
      expect(Number(audit.rows[0]?.count)).toBe(1);

      for (const status of ["IN_PROGRESS", "DONE"]) {
        const step = await provider.post(`/v1/providers/me/jobs/${id}/status`).send({ status });
        expect(step.status, `moving to ${status} failed: ${JSON.stringify(step.body)}`).toBe(200);
        expect(bodyOf<{ status?: string }>(step).status).toBe(status);
      }

      // A second tap on DONE is a conflict, not a success that did not happen.
      const again = await provider
        .post(`/v1/providers/me/jobs/${id}/status`)
        .send({ status: "DONE" });
      expect(again.status).toBeGreaterThanOrEqual(400);

      // A provider who does not hold the job is refused, named.
      const stranger = stack.app.as(randomUUID(), "PROVIDER");
      const notMine = await stranger.post(`/v1/providers/me/jobs/${id}/status`).send({
        status: "EN_ROUTE",
      });
      expect(notMine.status).toBeGreaterThanOrEqual(400);
      expect(notMine.status).toBeLessThan(500);

      // And the customer can now rate the job that actually happened.
      const rated = await stack.app
        .as(stack.customerId, "CUSTOMER")
        .post(`/v1/requests/${id}/rating`)
        .send({ stars: 5 });
      expect(rated.status).toBe(201);

      const held = await stack.db.client.query<{ count: string }>(
        "SELECT count(*) FROM request_status_history WHERE request_id = $1 AND actor_role = 'PROVIDER'",
        [id],
      );
      expect(Number(held.rows[0]?.count)).toBeGreaterThan(0);
    } finally {
      await stopStack(stack);
    }
  });

  it("refuses a request created without an idempotency key", async () => {
    const stack = await startStack();
    try {
      // A retry without the key's protection is how one stranded car gets two providers, so the
      // route demands it rather than trusting the client to have remembered (docs/API-DESIGN.md §3).
      const created = await stack.app
        .as(stack.customerId, "CUSTOMER")
        .post("/v1/requests")
        .send({
          problemType: "FLAT_TYRE",
          vehicleClass: "CITADINE",
          pickup: { lat: 36.19, lng: 5.41 },
          pickupManual: true,
        });
      expect(created.status).toBeGreaterThanOrEqual(400);
      expect(created.status).toBeLessThan(500);

      const rows = await stack.db.client.query<{ count: string }>(
        "SELECT count(*) FROM service_requests WHERE customer_id = $1",
        [stack.customerId],
      );
      expect(Number(rows.rows[0]?.count)).toBe(0);
    } finally {
      await stopStack(stack);
    }
  });

  it("refuses one customer reading another's request", async () => {
    const stack = await startStack();
    try {
      const id = await createServiceCall(stack);
      const stranger = randomUUID();

      const read = await stack.app.as(stranger, "CUSTOMER").get(`/v1/requests/${id}`);
      expect(read.status).toBeGreaterThanOrEqual(400);
      expect(read.status).toBeLessThan(500);

      // And the same for the write routes: object-level authorization is checked on the row, never
      // on the path.
      const cancelled = await stack.app
        .as(stranger, "CUSTOMER")
        .post(`/v1/requests/${id}/cancel`)
        .send({ reason: "OTHER" });
      expect(cancelled.status).toBeGreaterThanOrEqual(400);
      expect(cancelled.status).toBeLessThan(500);
    } finally {
      await stopStack(stack);
    }
  });

  it("mints a share link only for the customer who owns the request", async () => {
    // KL-40's other half. The shared link is minted with 16 random bytes and a four-hour expiry, and
    // its URL points at the CUSTOMER APP (`CUSTOMER_APP_URL`), not at this API: a recipient holding
    // the link must get a page that reads it, not a page of JSON with no way to follow.
    const stack = await startStack();
    try {
      const id = await createServiceCall(stack);

      const minted = await stack.app
        .as(stack.customerId, "CUSTOMER")
        .post(`/v1/requests/${id}/share`)
        .send();
      // 201: the call MINTED a share token, and the contract says so (openapi.yaml, shareRequest).
      expect(minted.status).toBe(201);
      const url = bodyOf<{ url?: string }>(minted).url ?? "";
      expect(url.startsWith("http://localhost:5173/trips/")).toBe(true);
      expect(url.endsWith("/live")).toBe(false);

      const stored = await stack.db.client.query<{ token: string; expires_at: Date }>(
        "SELECT token, expires_at FROM trip_share_tokens WHERE request_id = $1",
        [id],
      );
      const token = stored.rows[0]?.token ?? "";
      expect(token).toMatch(/^[0-9a-f]{32}$/);
      // The URL carries exactly the token the row holds: the recipient's link and the route's key
      // are the same value, so a working page is not a coincidence of two generators agreeing.
      expect(url).toBe(`http://localhost:5173/trips/${token}`);
      // Four hours, not "some time later": a token that outlived the trip would be a permanent leak.
      const hours = (stored.rows[0]?.expires_at.getTime() ?? 0) - Date.now();
      expect(hours).toBeGreaterThan(3.5 * 60 * 60 * 1000);
      expect(hours).toBeLessThan(4.5 * 60 * 60 * 1000);

      // A re-mint refreshes the expiry and NEVER changes the token: the recipient's link keeps
      // working, and a caller cannot rotate their way into a second live token for one trip.
      const again = await stack.app
        .as(stack.customerId, "CUSTOMER")
        .post(`/v1/requests/${id}/share`)
        .send();
      expect(again.status).toBe(201);
      const rows = await stack.db.client.query<{ count: string }>(
        "SELECT count(*) FROM trip_share_tokens WHERE request_id = $1",
        [id],
      );
      expect(Number(rows.rows[0]?.count)).toBe(1);
      const same = await stack.db.client.query<{ token: string }>(
        "SELECT token FROM trip_share_tokens WHERE request_id = $1",
        [id],
      );
      expect(same.rows[0]?.token).toBe(token);

      // A stranger — and even the provider doing the job — is refused, because a link a provider
      // could re-mint is a link whose expiry is not the customer's to control.
      const stranger = await stack.app
        .as(randomUUID(), "CUSTOMER")
        .post(`/v1/requests/${id}/share`)
        .send();
      expect(stranger.status).toBeGreaterThanOrEqual(400);
      expect(stranger.status).toBeLessThan(500);
    } finally {
      await stopStack(stack);
    }
  });
});
