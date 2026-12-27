/**
 * The proposal-priced flow over HTTP, against real PostgreSQL and Redis.
 *
 * This is the acceptance test for ADR-0017: a provider answers an offer with a proposal, the customer
 * sees it, selects it, and the agreed price is frozen beside the untouched reference snapshot. It
 * also attacks the rule that matters most: two selections cannot both win.
 */

import { describe, expect, it } from "vitest";
import { Global, Module, type Type } from "@nestjs/common";
import { randomUUID } from "node:crypto";
import pg from "pg";
import { RedisContainer, type StartedRedisContainer } from "@testcontainers/redis";
import { systemClock } from "@roadhelp/shared";
import { FixedRouting } from "@roadhelp/dispatch";
import { DispatchModule } from "../src/dispatch/dispatch.module.js";
import { ENV_TOKEN, PG_POOL } from "../src/app.tokens.js";
import { NoDeliveryAdapter } from "../src/auth/delivery.adapter.js";
import { OTP_DELIVERY, RATE_LIMIT_STORE } from "../src/auth/auth.tokens.js";
import { PostgresTariffStore } from "../src/tariff/tariff-store.js";
import { DISPATCH_QUEUE } from "../src/dispatch/tokens.js";
import { CLOCK_PROVIDER, TARIFF_STORE_PROVIDER } from "../src/tariff/tokens.js";
import { buildConfig, type Env } from "../src/config/env.schema.js";
import { startTestDatabase, type TestDatabase } from "./postgis-container.js";
import { createApiTestApp, type TestApp } from "./nest-test-app.js";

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

interface Stack {
  readonly db: TestDatabase;
  readonly redis: StartedRedisContainer;
  readonly app: TestApp;
  readonly customerId: string;
  readonly pool: pg.Pool;
}

async function startStack(): Promise<Stack> {
  const db = await startTestDatabase();
  const redis = await new RedisContainer("redis:7-alpine").start();
  const customerId = randomUUID();
  await db.client.query(
    `INSERT INTO users (id, phone_e164, role, status, locale, consent_given_at, consent_version)
     VALUES ($1, $2, 'CUSTOMER', 'ACTIVE', 'ar', now(), 'integration')`,
    [customerId, `+2135551${String(Math.floor(Math.random() * 90_000) + 10_000)}`],
  );
  const env = buildConfig({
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
    // The suite must not depend on a running OSRM: fixed road distance/duration exercises the same
    // quote -> dispatch path in CI, where no map stack exists.
    routing: new FixedRouting({
      distanceMeters: 4_200,
      durationSeconds: 420,
      source: "osrm",
    }),
  });
  await app.app
    .get<{ whenReady(timeoutMs?: number): Promise<void> }>(RATE_LIMIT_STORE, { strict: false })
    .whenReady();
  await app.app
    .get<{ whenReady(timeoutMs?: number): Promise<void> }>(DISPATCH_QUEUE, { strict: false })
    .whenReady();
  return { db, redis, app, customerId, pool };
}

async function stopStack(stack: Stack): Promise<void> {
  await stack.app.close();
  await stack.pool.end();
  await stack.redis.stop();
  await stack.db.stop();
}

async function insertProvider(
  client: pg.Client,
  label: string,
): Promise<{ providerId: string; userId: string }> {
  const userId = randomUUID();
  const providerId = randomUUID();
  await client.query(
    `INSERT INTO users (id, phone_e164, role, status, locale, consent_given_at, consent_version)
     VALUES ($1, $2, 'PROVIDER', 'ACTIVE', 'ar', now(), 'integration')`,
    [userId, `+2135552${String(Math.floor(Math.random() * 90_000) + 10_000)}`],
  );
  await client.query(
    `INSERT INTO providers
       (id, user_id, provider_class, legal_name, status, accepted_terms_at, is_online,
        last_position, last_position_at)
     VALUES ($1, $2, 'VULCANISATEUR', $3, 'VERIFIED', now(), true,
             ST_SetSRID(ST_MakePoint(5.41, 36.19), 4326)::geography, now())`,
    [providerId, userId, `Proposal ${label}`],
  );
  return { providerId, userId };
}

/** Create a request and walk it to OFFERED, the state in which proposals are legal. */
async function createOfferedRequest(
  stack: Stack,
): Promise<{ requestId: string; referenceMinor: number }> {
  const created = await stack.app
    .as(stack.customerId, "CUSTOMER")
    .post("/v1/requests")
    .set("idempotency-key", randomUUID())
    .send({
      problemType: "FLAT_TYRE",
      vehicleClass: "CITADINE",
      pickup: { lat: 36.19, lng: 5.41 },
      pickupManual: true,
      destination: { lat: 36.2, lng: 5.42 },
    });
  expect(created.status).toBe(201);
  const body = created.body as { id: string; price: { totalMinor: number } };
  for (const status of ["SEARCHING", "OFFERED"]) {
    await stack.db.client.query(`UPDATE service_requests SET status = $2 WHERE id = $1`, [
      body.id,
      status,
    ]);
  }
  return { requestId: body.id, referenceMinor: body.price.totalMinor };
}

async function insertOffer(
  stack: Stack,
  requestId: string,
  providerId: string,
  referenceMinor: number,
  rank: number,
  etaSeconds = 300,
  bounds: { readonly minMinor: number; readonly maxMinor: number; readonly enforced: boolean } = {
    minMinor: 100,
    maxMinor: 1_000_000_000,
    enforced: false,
  },
): Promise<string> {
  const offerId = randomUUID();
  await stack.db.client.query(
    `INSERT INTO offers
       (id, request_id, provider_id, rank, status, expires_at, distance_m, eta_s,
        reference_price_minor, range_min_minor, range_max_minor, service_type, range_enforced)
     VALUES ($1, $2, $3, $4, 'OFFERED', now() + interval '10 minutes', 4000, $5,
             $6, $7, $8, 'TYRE_CHANGE', $9)`,
    [
      offerId,
      requestId,
      providerId,
      rank,
      etaSeconds,
      referenceMinor,
      bounds.minMinor,
      bounds.maxMinor,
      bounds.enforced,
    ],
  );
  return offerId;
}

describe("the proposal flow", () => {
  it("submits, lists and selects a proposal; the agreed price freezes and siblings close", async () => {
    const stack = await startStack();
    try {
      const { requestId, referenceMinor } = await createOfferedRequest(stack);
      const p1 = await insertProvider(stack.db.client, "Alpha");
      const p2 = await insertProvider(stack.db.client, "Beta");
      const offer1 = await insertOffer(stack, requestId, p1.providerId, referenceMinor, 1, 300);
      const offer2 = await insertOffer(stack, requestId, p2.providerId, referenceMinor, 2, 600);

      const priceDzd = Math.ceil((referenceMinor * 0.95) / 100);
      const proposed = await stack.app
        .as(p1.userId, "PROVIDER")
        .post(`/v1/offers/${offer1}/propose`)
        .send({ priceDzd });
      expect(proposed.status, JSON.stringify(proposed.body)).toBe(200);
      const proposalBody = proposed.body as {
        proposal: { proposalId: string; priceMinor: number; priceSource: string };
        waiting: boolean;
      };
      expect(proposalBody.proposal.priceMinor).toBe(priceDzd * 100);
      expect(proposalBody.proposal.priceSource).toBe("PROPOSAL");
      expect(proposalBody.waiting).toBe(true);

      const second = await stack.app
        .as(p2.userId, "PROVIDER")
        .post(`/v1/offers/${offer2}/accept-reference`)
        .send({});
      expect(second.status, JSON.stringify(second.body)).toBe(200);
      const secondProposal = (second.body as { proposal: { proposalId: string } }).proposal;

      const listed = await stack.app
        .as(stack.customerId, "CUSTOMER")
        .get(`/v1/requests/${requestId}/proposals`);
      expect(listed.status, JSON.stringify(listed.body)).toBe(200);
      const list = listed.body as {
        proposals: {
          proposalId: string;
          priceMinor: number;
          highPriceWarning: boolean;
        }[];
        reference: { totalMinor: number };
        range: { minDzd: number; maxDzd: number; enforced: boolean };
        highPriceWarningMultiple: number;
        highPriceWarningThresholdMinor: number;
      };
      expect(list.proposals).toHaveLength(2);
      expect(list.reference.totalMinor).toBe(referenceMinor);
      expect(list.range.minDzd).toBe(1);
      expect(list.range.enforced).toBe(false);
      expect(list.highPriceWarningMultiple).toBe(2);
      expect(list.highPriceWarningThresholdMinor).toBe(referenceMinor * 2);
      expect(list.proposals.every((proposal) => proposal.highPriceWarning === false)).toBe(true);

      const selected = await stack.app
        .as(stack.customerId, "CUSTOMER")
        .post(`/v1/requests/${requestId}/proposals/${proposalBody.proposal.proposalId}/select`)
        .set("idempotency-key", randomUUID())
        .send({});
      expect(selected.status, JSON.stringify(selected.body)).toBe(200);
      expect((selected.body as { agreedPriceMinor: number }).agreedPriceMinor).toBe(priceDzd * 100);

      // A repeat with the same proposal is the same job, never "another customer took it".
      const replay = await stack.app
        .as(stack.customerId, "CUSTOMER")
        .post(`/v1/requests/${requestId}/proposals/${proposalBody.proposal.proposalId}/select`)
        .set("idempotency-key", randomUUID())
        .send({});
      expect(replay.status).toBe(200);
      expect((replay.body as { replayed: boolean }).replayed).toBe(true);

      // A different proposal after the selection is refused.
      const other = await stack.app
        .as(stack.customerId, "CUSTOMER")
        .post(`/v1/requests/${requestId}/proposals/${secondProposal.proposalId}/select`)
        .set("idempotency-key", randomUUID())
        .send({});
      expect(other.status).toBe(409);

      const row = await stack.db.client.query<{
        status: string;
        agreed_price_minor: number;
        agreed_price_source: string;
        reference: number;
        selected_offer_id: string;
      }>(
        `SELECT status::text, agreed_price_minor, agreed_price_source,
                (price_snapshot->>'totalMinor')::int AS reference, selected_offer_id
           FROM service_requests WHERE id = $1`,
        [requestId],
      );
      expect(row.rows[0]?.status).toBe("ACCEPTED");
      expect(row.rows[0]?.agreed_price_minor).toBe(priceDzd * 100);
      expect(row.rows[0]?.agreed_price_source).toBe("PROPOSAL");
      expect(row.rows[0]?.reference).toBe(referenceMinor);
      expect(row.rows[0]?.selected_offer_id).toBe(offer1);

      const offers = await stack.db.client.query<{ id: string; status: string }>(
        `SELECT id, status FROM offers WHERE request_id = $1 ORDER BY rank`,
        [requestId],
      );
      expect(offers.rows.map((rest) => rest.status)).toEqual(["ACCEPTED", "CANCELLED"]);

      const audit = await stack.db.client.query<{ action: string }>(
        `SELECT action FROM audit_log WHERE entity_id = $1 ORDER BY created_at`,
        [requestId],
      );
      expect(audit.rows.map((entry) => entry.action)).toEqual(
        expect.arrayContaining([
          "offer.proposed",
          "offer.reference_accepted",
          "request.proposal_selected",
        ]),
      );
    } finally {
      await stopStack(stack);
    }
  }, 120_000);

  it("accepts a price above the old band and auto-selects the best under a budget", async () => {
    const stack = await startStack();
    try {
      const { requestId, referenceMinor } = await createOfferedRequest(stack);
      const p1 = await insertProvider(stack.db.client, "Cheap");
      const p2 = await insertProvider(stack.db.client, "Fast");
      const offer1 = await insertOffer(stack, requestId, p1.providerId, referenceMinor, 1, 900);
      const offer2 = await insertOffer(stack, requestId, p2.providerId, referenceMinor, 2, 120);

      // 160% of the reference was refused under the old 80%-150% band; ADR-0018 accepts any positive
      // whole-dinar price up to the technical ceiling.
      const generousDzd = Math.ceil((referenceMinor * 1.6) / 100);
      const accepted = await stack.app
        .as(p1.userId, "PROVIDER")
        .post(`/v1/offers/${offer1}/propose`)
        .send({ priceDzd: generousDzd });
      expect(accepted.status, JSON.stringify(accepted.body)).toBe(200);
      expect((accepted.body as { proposal: { priceMinor: number } }).proposal.priceMinor).toBe(
        generousDzd * 100,
      );

      const fastDzd = Math.floor((referenceMinor * 0.95) / 100);
      expect(
        (
          await stack.app
            .as(p2.userId, "PROVIDER")
            .post(`/v1/offers/${offer2}/propose`)
            .send({ priceDzd: fastDzd })
        ).status,
      ).toBe(200);

      // The budget covers both, so the SOONEST arrival wins even though it is dearer.
      const budget = await stack.app
        .as(stack.customerId, "CUSTOMER")
        .put(`/v1/requests/${requestId}/budget`)
        .send({ maxBudgetDzd: fastDzd });
      expect(budget.status, JSON.stringify(budget.body)).toBe(200);
      const selected = (budget.body as { selected: { priceMinor: number } | null }).selected;
      expect(selected?.priceMinor).toBe(fastDzd * 100);

      const row = await stack.db.client.query<{ agreed_price_minor: number }>(
        `SELECT agreed_price_minor FROM service_requests WHERE id = $1`,
        [requestId],
      );
      expect(row.rows[0]?.agreed_price_minor).toBe(fastDzd * 100);
    } finally {
      await stopStack(stack);
    }
  }, 120_000);

  it("enforces an optional band only when an administrator explicitly enabled it", async () => {
    const stack = await startStack();
    try {
      const { requestId, referenceMinor } = await createOfferedRequest(stack);
      const p1 = await insertProvider(stack.db.client, "Banded");
      const offer = await insertOffer(stack, requestId, p1.providerId, referenceMinor, 1, 300, {
        minMinor: Math.ceil(referenceMinor * 0.8),
        maxMinor: Math.floor(referenceMinor * 1.5),
        enforced: true,
      });

      const tooHigh = Math.ceil((referenceMinor * 1.6) / 100);
      const refused = await stack.app
        .as(p1.userId, "PROVIDER")
        .post(`/v1/offers/${offer}/propose`)
        .send({ priceDzd: tooHigh });
      expect(refused.status).toBe(400);

      const listed = await stack.app
        .as(stack.customerId, "CUSTOMER")
        .get(`/v1/requests/${requestId}/proposals`);
      expect(listed.status).toBe(200);
      expect((listed.body as { range: { enforced: boolean } }).range.enforced).toBe(true);
    } finally {
      await stopStack(stack);
    }
  }, 120_000);

  it("flags a high price for the customer without refusing it", async () => {
    const stack = await startStack();
    try {
      const { requestId, referenceMinor } = await createOfferedRequest(stack);
      const p1 = await insertProvider(stack.db.client, "Expensive");
      const offer = await insertOffer(stack, requestId, p1.providerId, referenceMinor, 1, 300);
      const highDzd = Math.ceil((referenceMinor * 3.1) / 100);

      const proposed = await stack.app
        .as(p1.userId, "PROVIDER")
        .post(`/v1/offers/${offer}/propose`)
        .send({ priceDzd: highDzd });
      expect(proposed.status, JSON.stringify(proposed.body)).toBe(200);

      const listed = await stack.app
        .as(stack.customerId, "CUSTOMER")
        .get(`/v1/requests/${requestId}/proposals`);
      const body = listed.body as {
        proposals: { priceMinor: number; highPriceWarning: boolean }[];
        highPriceWarningThresholdMinor: number;
      };
      expect(body.proposals[0]?.priceMinor).toBe(highDzd * 100);
      expect(body.proposals[0]?.highPriceWarning).toBe(true);
      expect(body.highPriceWarningThresholdMinor).toBe(referenceMinor * 2);
    } finally {
      await stopStack(stack);
    }
  }, 120_000);

  it("lets the customer decline every proposal, wait, or widen the search", async () => {
    const stack = await startStack();
    try {
      const { requestId, referenceMinor } = await createOfferedRequest(stack);
      const p1 = await insertProvider(stack.db.client, "One");
      const p2 = await insertProvider(stack.db.client, "Two");
      const offer1 = await insertOffer(stack, requestId, p1.providerId, referenceMinor, 1, 300);
      const offer2 = await insertOffer(stack, requestId, p2.providerId, referenceMinor, 2, 600);
      for (const [index, offer] of [offer1, offer2].entries()) {
        const userId = index === 0 ? p1.userId : p2.userId;
        const response = await stack.app
          .as(userId, "PROVIDER")
          .post(`/v1/offers/${offer}/propose`)
          .send({ priceDzd: Math.round(referenceMinor / 100) + index });
        expect(response.status, JSON.stringify(response.body)).toBe(200);
      }

      // Wait: decline all, keep the same radius, request returns to SEARCHING.
      const waiting = await stack.app
        .as(stack.customerId, "CUSTOMER")
        .post(`/v1/requests/${requestId}/proposals/decline-all`)
        .send({ widenSearch: false });
      expect(waiting.status, JSON.stringify(waiting.body)).toBe(200);
      expect(waiting.body).toMatchObject({
        status: "SEARCHING",
        declinedProposals: 2,
        declinedOffers: 2,
        widenSearch: false,
        searchRadiusMeters: 20_000,
        dispatchQueued: true,
      });
      const rows = await stack.db.client.query<{
        status: string;
        proposal_status: string;
        search_radius_m: number | null;
      }>(
        `SELECT r.status::text, p.status AS proposal_status, r.search_radius_m
           FROM service_requests r JOIN offer_proposals p ON p.request_id = r.id
          WHERE r.id = $1`,
        [requestId],
      );
      expect(rows.rows.every((row) => row.status === "SEARCHING")).toBe(true);
      expect(rows.rows.every((row) => row.proposal_status === "CANCELLED")).toBe(true);
      expect(rows.rows[0]?.search_radius_m).toBeNull();

      const offers = await stack.db.client.query<{ status: string }>(
        `SELECT status::text FROM offers WHERE request_id = $1`,
        [requestId],
      );
      expect(offers.rows.every((row) => row.status === "CANCELLED")).toBe(true);

      // Widen: same request, search radius doubles and the audit trail records the choice.
      const widened = await stack.app
        .as(stack.customerId, "CUSTOMER")
        .post(`/v1/requests/${requestId}/proposals/decline-all`)
        .send({ widenSearch: true });
      expect(widened.status, JSON.stringify(widened.body)).toBe(200);
      expect(widened.body).toMatchObject({
        status: "SEARCHING",
        widenSearch: true,
        searchRadiusMeters: 40_000,
      });
      const radius = await stack.db.client.query<{ search_radius_m: number }>(
        `SELECT search_radius_m FROM service_requests WHERE id = $1`,
        [requestId],
      );
      expect(radius.rows[0]?.search_radius_m).toBe(40_000);
      const audit = await stack.db.client.query<{ action: string }>(
        `SELECT action FROM audit_log WHERE entity_id = $1 AND action = 'request.proposals_declined_all'`,
        [requestId],
      );
      expect(audit.rowCount).toBe(2);
    } finally {
      await stopStack(stack);
    }
  }, 120_000);
});
