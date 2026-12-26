/**
 * The Phase 5 admin surface against a real PostgreSQL container.
 *
 * The rules this file exists to prove, each one a sentence from the roadmap or the security register:
 *
 *  1. the queue lists PENDING providers with a MASKED phone, and a moderator may read it while a
 *     customer may not;
 *  2. verifying requires every required document to be approved — an empty account cannot be waved
 *     through — and the decision lands in the append-only audit log;
 *  3. suspending a provider cancels the offers they can no longer answer AND removes them from a
 *     dispatch round (the candidate query already requires status VERIFIED, but a test that only
 *     reads the status would not prove dispatch filtered them);
 *  4. a tariff version with a cap below the floor is refused, a valid one closes the previous
 *     version, and a moderator cannot create one;
 *  5. a dispute goes DONE -> DISPUTED -> RESOLVED through the shared state machine, with history and
 *     audit rows; an illegal source state is a 409, not a silent no-op;
 *  6. the live map reports COARSE positions and the metrics count what the database holds.
 */

import { randomUUID } from "node:crypto";
import { Global, Module, type Type } from "@nestjs/common";
import pg from "pg";
import { describe, expect, it } from "vitest";
import type { DispatchPolicy } from "@roadhelp/shared";
import { DispatchService, RequestStateMachine, type RoutingPort } from "@roadhelp/dispatch";
import { AdminModule } from "../src/admin/admin.module.js";
import { ENV_TOKEN, PG_POOL } from "../src/app.tokens.js";
import { OTP_DELIVERY } from "../src/auth/auth.tokens.js";
import { NoDeliveryAdapter } from "../src/auth/delivery.adapter.js";
import { CLOCK_PROVIDER } from "../src/tariff/tokens.js";
import { buildConfig } from "../src/config/env.schema.js";
import type { Env } from "../src/config/env.schema.js";
import { systemClock } from "@roadhelp/shared";
import { startTestDatabase, type TestDatabase } from "./postgis-container.js";
import { bodyOf, createApiTestApp, type TestApp } from "./nest-test-app.js";

interface Seeded {
  readonly customerId: string;
  readonly adminUserId: string;
  readonly moderatorUserId: string;
  readonly providerAUser: string;
  readonly providerA: string;
  readonly providerBUser: string;
  readonly providerB: string;
}

interface Stack {
  readonly db: TestDatabase;
  readonly app: TestApp;
  readonly pool: pg.Pool;
  readonly seeded: Seeded;
}

const ROUTE_SECONDS = 300;
const routing: RoutingPort = {
  route: () => Promise.resolve({ distanceMeters: 1000, durationSeconds: ROUTE_SECONDS }),
} as unknown as RoutingPort;

const POLICY: DispatchPolicy = {
  maxRounds: 3,
  batchSize: 3,
  searchRadiusMeters: 50_000,
  offerTimeoutSeconds: 120,
  candidateLimit: 20,
};

function globalProviders(env: Env, pool: pg.Pool): Type<unknown> {
  @Global()
  @Module({
    providers: [
      { provide: ENV_TOKEN, useValue: env },
      { provide: PG_POOL, useValue: pool },
      { provide: CLOCK_PROVIDER, useValue: systemClock },
      // AdminModule now imports RealtimeModule, whose AuthModule needs the delivery port. This suite
      // never asks for a code; the adapter that REFUSES is the honest stand-in (AGENTS.md §2.2).
      { provide: OTP_DELIVERY, useValue: new NoDeliveryAdapter() },
    ],
    exports: [ENV_TOKEN, PG_POOL, CLOCK_PROVIDER, OTP_DELIVERY],
  })
  class Globals {}
  return Globals;
}

async function insertUser(
  client: pg.Client,
  role: "CUSTOMER" | "ADMIN" | "MODERATOR" | "PROVIDER",
  suffix: string,
): Promise<string> {
  const id = randomUUID();
  await client.query(
    `INSERT INTO users (id, phone_e164, role, status, locale, consent_given_at, consent_version)
     VALUES ($1, $2, $3, 'ACTIVE', 'ar', now(), 'integration')`,
    [id, `+213555${suffix}`, role],
  );
  return id;
}

/** A VERIFIED, online provider with a position and one capability, ready for a dispatch round. */
async function insertReadyProvider(
  client: pg.Client,
  userId: string,
  suffix: string,
  lat: number,
  lng: number,
): Promise<string> {
  const providerId = randomUUID();
  await client.query(
    `INSERT INTO providers
       (id, user_id, provider_class, legal_name, status, accepted_terms_at, is_online,
        last_position, last_position_at)
     VALUES ($1, $2, 'TOW_TRUCK', $3, 'VERIFIED', now(), true,
       ST_SetSRID(ST_MakePoint($4, $5), 4326)::geography, now())`,
    [providerId, userId, `Dépannage ${suffix}`, lng, lat],
  );
  await client.query(
    `INSERT INTO provider_capabilities (provider_id, service_type, vehicle_class)
     VALUES ($1, 'TOW_TO_DESTINATION', 'CITADINE')`,
    [providerId],
  );
  return providerId;
}

/** A request walked DRAFT -> ... -> SEARCHING, because the trigger refuses any other INSERT. */
async function insertSearchingRequest(
  client: pg.Client,
  customerId: string,
  lat: number,
  lng: number,
): Promise<string> {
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
      customerId,
      lng,
      lat,
      JSON.stringify({
        totalMinor: 4500,
        currency: "DZD",
        distanceMeters: 1000,
        capApplied: false,
      }),
    ],
  );
  for (const status of ["PENDING_PRICING", "AWAITING_CONFIRMATION", "SEARCHING"]) {
    await client.query(`UPDATE service_requests SET status = $2 WHERE id = $1`, [
      requestId,
      status,
    ]);
  }
  return requestId;
}

async function startStack(): Promise<Stack> {
  const db = await startTestDatabase();
  const customerId = await insertUser(db.client, "CUSTOMER", "000001");
  const adminUserId = await insertUser(db.client, "ADMIN", "000002");
  const moderatorUserId = await insertUser(db.client, "MODERATOR", "000003");
  const providerAUser = await insertUser(db.client, "PROVIDER", "000004");
  const providerBUser = await insertUser(db.client, "PROVIDER", "000005");
  const providerA = await insertReadyProvider(db.client, providerAUser, "A", 36.19, 5.41);
  const providerB = await insertReadyProvider(db.client, providerBUser, "B", 36.2, 5.42);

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
    DATABASE_URL: db.connectionString,
    MIGRATION_DATABASE_URL: db.connectionString,
    REDIS_URL: "redis://127.0.0.1:6379",
    JWT_ACCESS_SECRET: "integration-test-only-not-a-secret",
    JWT_ISSUER: "roadhelp-dz-test",
    JWT_AUDIENCE: "roadhelp-dz-test",
  });
  const pool = new pg.Pool({ connectionString: db.connectionString });
  const app = await createApiTestApp({
    moduleClass: AdminModule,
    connectionString: db.connectionString,
    env,
    extraModules: [globalProviders(env, pool)],
  });
  return {
    db,
    app,
    pool,
    seeded: {
      customerId,
      adminUserId,
      moderatorUserId,
      providerAUser,
      providerA,
      providerBUser,
      providerB,
    },
  };
}

async function stopStack(stack: Stack): Promise<void> {
  await stack.app.close();
  await stack.pool.end();
  await stack.db.stop();
}

/** Approve every required, active requirement for a tow truck, with no expiry. */
async function approveAllRequiredDocuments(
  client: pg.Client,
  providerId: string,
  reviewerId: string,
): Promise<void> {
  const requirements = await client.query<{ id: string }>(
    `SELECT id FROM document_requirements
      WHERE is_active AND is_required
        AND (applies_to_provider_class IS NULL OR applies_to_provider_class = 'TOW_TRUCK')`,
  );
  for (const requirement of requirements.rows) {
    await client.query(
      `INSERT INTO provider_documents
         (provider_id, requirement_id, storage_key, status, reviewed_by, reviewed_at, expires_at)
       VALUES ($1, $2, $3, 'APPROVED', $4, now(), now() + interval '1 year')`,
      [providerId, requirement.id, `integration/${providerId}/${requirement.id}.pdf`, reviewerId],
    );
  }
}

describe("the admin surface against a real database", () => {
  it("lists the pending queue with a masked phone, for staff only", async () => {
    const stack = await startStack();
    try {
      // The stack seeds both providers VERIFIED; the queue works PENDING, so one is put back where a
      // new account would be. A direct UPDATE of the status enum is allowed — the state machine's
      // trigger is about the REQUEST lifecycle, not a provider application.
      await stack.db.client.query(
        `UPDATE providers SET status = 'PENDING', is_online = false WHERE id = $1`,
        [stack.seeded.providerB],
      );
      const queue = await stack.app
        .as(stack.seeded.moderatorUserId, "MODERATOR")
        .get("/v1/admin/queue");
      expect(queue.status).toBe(200);
      const body = bodyOf<{
        items?: { providerId?: string; phoneMasked?: string; status?: string }[];
      }>(queue);
      const pending = body.items?.filter((item) => item.providerId === stack.seeded.providerB);
      expect(pending).toHaveLength(1);
      expect(pending?.[0]?.status).toBe("PENDING");
      // Masked: the operator prefix and the last two digits only, and NOT the full E.164.
      expect(pending?.[0]?.phoneMasked).toBe("+213 55 … 05");
      expect(pending?.[0]?.phoneMasked).not.toBe("+213555000005");
      // No field, under any name, may carry the full E.164: asserting only the masked field would
      // miss a second `phoneE164` key (Phase 5 review).
      expect(JSON.stringify(pending?.[0])).not.toContain("+213555000005");
      expect(Object.keys(pending?.[0] ?? {})).not.toContain("phoneE164");

      const customer = await stack.app
        .as(stack.seeded.customerId, "CUSTOMER")
        .get("/v1/admin/queue");
      expect(customer.status).toBe(403);
      expect(bodyOf<{ code?: string }>(customer).code).toBe("forbidden");
    } finally {
      await stopStack(stack);
    }
  });

  it("refuses verification without the documents, then records the decision in the audit log", async () => {
    const stack = await startStack();
    try {
      await stack.db.client.query(
        `UPDATE providers SET status = 'PENDING', is_online = false WHERE id = $1`,
        [stack.seeded.providerA],
      );
      const refused = await stack.app
        .as(stack.seeded.adminUserId, "ADMIN")
        .post(`/v1/admin/providers/${stack.seeded.providerA}/status`)
        .send({ status: "VERIFIED" });
      expect(refused.status).toBe(409);
      expect(bodyOf<{ code?: string }>(refused).code).toBe("conflict");

      await approveAllRequiredDocuments(
        stack.db.client,
        stack.seeded.providerA,
        stack.seeded.adminUserId,
      );

      // A REPLACEMENT document that is still PENDING must block verification even though an earlier
      // approval exists: the LATEST submission per requirement is the one under review.
      const firstRequirement = await stack.db.client.query<{ id: string }>(
        `SELECT id FROM document_requirements
          WHERE is_active AND is_required
            AND (applies_to_provider_class IS NULL OR applies_to_provider_class = 'TOW_TRUCK')
          ORDER BY id LIMIT 1`,
      );
      const requirementId = firstRequirement.rows[0]?.id ?? "";
      const replacement = await stack.db.client.query<{ id: string }>(
        `INSERT INTO provider_documents
           (provider_id, requirement_id, storage_key, status, expires_at)
         VALUES ($1, $2, 'integration/replacement.pdf', 'PENDING', now() + interval '1 year')
         RETURNING id`,
        [stack.seeded.providerA, requirementId],
      );
      const stale = await stack.app
        .as(stack.seeded.adminUserId, "ADMIN")
        .post(`/v1/admin/providers/${stack.seeded.providerA}/status`)
        .send({ status: "VERIFIED" });
      expect(stale.status).toBe(409);
      await stack.db.client.query(
        `UPDATE provider_documents
            SET status = 'APPROVED', reviewed_by = $2, reviewed_at = now()
          WHERE id = $1`,
        [replacement.rows[0]?.id ?? "", stack.seeded.adminUserId],
      );

      const verified = await stack.app
        .as(stack.seeded.adminUserId, "ADMIN")
        .post(`/v1/admin/providers/${stack.seeded.providerA}/status`)
        .send({ status: "VERIFIED" });
      expect(verified.status).toBe(200);
      expect(bodyOf<{ status?: string }>(verified).status).toBe("VERIFIED");

      const audit = await stack.app
        .as(stack.seeded.adminUserId, "ADMIN")
        .get(
          `/v1/admin/audit?entityType=provider&entityId=${stack.seeded.providerA}` +
            "&action=provider.status_changed",
        );
      expect(audit.status).toBe(200);
      const entries = bodyOf<{ items?: { after?: { status?: string } }[] }>(audit).items ?? [];
      expect(entries.length).toBe(1);
      expect(entries[0]?.after?.status).toBe("VERIFIED");

      // A ban is terminal: a second decision from BANNED cannot revert it.
      const banned = await stack.app
        .as(stack.seeded.adminUserId, "ADMIN")
        .post(`/v1/admin/providers/${stack.seeded.providerA}/status`)
        .send({ status: "BANNED", reason: "fraudulent documents" });
      expect(banned.status).toBe(200);
      const revert = await stack.app
        .as(stack.seeded.adminUserId, "ADMIN")
        .post(`/v1/admin/providers/${stack.seeded.providerA}/status`)
        .send({ status: "VERIFIED" });
      expect(revert.status).toBe(409);

      // A suspension without a reason is a 400, from the schema, before any query runs.
      const missingReason = await stack.app
        .as(stack.seeded.adminUserId, "ADMIN")
        .post(`/v1/admin/providers/${stack.seeded.providerB}/status`)
        .send({ status: "SUSPENDED" });
      expect(missingReason.status).toBe(400);
    } finally {
      await stopStack(stack);
    }
  });

  it("suspending cancels open offers and removes the provider from the next dispatch round", async () => {
    const stack = await startStack();
    try {
      // An OPEN offer this provider can no longer answer.
      const offeredRequest = await insertSearchingRequest(
        stack.db.client,
        stack.seeded.customerId,
        36.19,
        5.41,
      );
      await stack.db.client.query(`UPDATE service_requests SET status = 'OFFERED' WHERE id = $1`, [
        offeredRequest,
      ]);
      await stack.db.client.query(
        `INSERT INTO offers (request_id, provider_id, rank, status, expires_at)
         VALUES ($1, $2, 1, 'OFFERED', now() + interval '2 minutes')`,
        [offeredRequest, stack.seeded.providerA],
      );

      const suspended = await stack.app
        .as(stack.seeded.adminUserId, "ADMIN")
        .post(`/v1/admin/providers/${stack.seeded.providerA}/status`)
        .send({ status: "SUSPENDED", reason: "documents expired" });
      expect(suspended.status).toBe(200);
      expect(bodyOf<{ offersCancelled?: number }>(suspended).offersCancelled).toBe(1);

      const cancelled = await stack.db.client.query<{ status: string }>(
        `SELECT status FROM offers WHERE request_id = $1 AND provider_id = $2`,
        [offeredRequest, stack.seeded.providerA],
      );
      expect(cancelled.rows[0]?.status).toBe("DECLINED");
      const provider = await stack.db.client.query<{ status: string; is_online: boolean }>(
        `SELECT status, is_online FROM providers WHERE id = $1`,
        [stack.seeded.providerA],
      );
      expect(provider.rows[0]?.status).toBe("SUSPENDED");
      expect(provider.rows[0]?.is_online).toBe(false);

      // A HELD job is deliberately kept: the customer is mid-service. The suspension cancels only
      // offers the provider can no longer answer.
      const heldRequest = await insertSearchingRequest(
        stack.db.client,
        stack.seeded.customerId,
        36.2,
        5.42,
      );
      for (const status of ["OFFERED", "ACCEPTED", "EN_ROUTE", "ARRIVED", "IN_PROGRESS"]) {
        await stack.db.client.query(`UPDATE service_requests SET status = $2 WHERE id = $1`, [
          heldRequest,
          status,
        ]);
      }
      await stack.db.client.query(
        `INSERT INTO offers (request_id, provider_id, rank, status, expires_at)
         VALUES ($1, $2, 1, 'ACCEPTED', now() + interval '5 minutes')`,
        [heldRequest, stack.seeded.providerA],
      );
      const suspendedHeld = await stack.app
        .as(stack.seeded.adminUserId, "ADMIN")
        .post(`/v1/admin/providers/${stack.seeded.providerA}/status`)
        .send({ status: "BANNED", reason: "ban while a held job exists" });
      expect(suspendedHeld.status).toBe(200);
      const heldAfter = await stack.db.client.query<{ status: string }>(
        `SELECT r.status FROM service_requests r JOIN offers o ON o.request_id = r.id
          WHERE r.id = $1 AND o.provider_id = $2 AND o.status = 'ACCEPTED'`,
        [heldRequest, stack.seeded.providerA],
      );
      expect(heldAfter.rows[0]?.status).toBe("IN_PROGRESS");

      // A fresh request: dispatch must not offer it to the suspended provider.
      const requestId = await insertSearchingRequest(
        stack.db.client,
        stack.seeded.customerId,
        36.19,
        5.41,
      );
      const dispatch = new DispatchService(
        stack.pool as unknown as pg.Pool,
        routing,
        new RequestStateMachine(stack.pool),
        POLICY,
      );
      const round = await dispatch.runRound({ requestId, actor: "SYSTEM" });
      const offeredProviders = await stack.db.client.query<{ provider_id: string }>(
        `SELECT provider_id FROM offers WHERE request_id = $1 AND status = 'OFFERED'`,
        [requestId],
      );
      expect(round.round).toBe(1);
      expect(offeredProviders.rows.map((row) => row.provider_id)).not.toContain(
        stack.seeded.providerA,
      );
      expect(offeredProviders.rows.map((row) => row.provider_id)).toContain(stack.seeded.providerB);
    } finally {
      await stopStack(stack);
    }
  });

  it("creates a tariff VERSION with the hard cap, and refuses a cap below the floor", async () => {
    const stack = await startStack();
    try {
      const current = await stack.app
        .as(stack.seeded.moderatorUserId, "MODERATOR")
        .get("/v1/admin/tariffs");
      expect(current.status).toBe(200);
      const before = bodyOf<{ current?: { version?: number; maxFareMinor?: number } }>(current);
      expect(before.current?.maxFareMinor).toBe(800000);

      const draft = {
        name: "Tarif 2026-12",
        baseFareMinor: 130000,
        perKmMinor: 500,
        minFareMinor: 90000,
        maxFareMinor: 900000,
        cancelFeeMinor: 35000,
        graceWindowSeconds: 120,
        nightSurchargeBp: 2000,
        remoteSurchargeBp: 1500,
        remoteThresholdKm: 40,
        nightWindowStartHour: 22,
        nightWindowEndHour: 6,
      };

      const moderator = await stack.app
        .as(stack.seeded.moderatorUserId, "MODERATOR")
        .post("/v1/admin/tariffs")
        .send(draft);
      expect(moderator.status).toBe(403);

      const belowFloor = await stack.app
        .as(stack.seeded.adminUserId, "ADMIN")
        .post("/v1/admin/tariffs")
        .send({ ...draft, maxFareMinor: 1000 });
      expect(belowFloor.status).toBe(400);

      const created = await stack.app
        .as(stack.seeded.adminUserId, "ADMIN")
        .post("/v1/admin/tariffs")
        .send(draft);
      expect(created.status).toBe(200);
      const createdBody = bodyOf<{ id?: string; version?: number; maxFareMinor?: number }>(created);
      expect(createdBody.maxFareMinor).toBe(900000);

      // A version is not only its fares: the vehicle-class multipliers live in their own table and a
      // version without them cannot price anything. The new version must carry the predecessor's.
      const multipliers = await stack.db.client.query<{ count: string }>(
        `SELECT count(*) FROM tariff_vehicle_classes WHERE tariff_id = $1`,
        [createdBody.id ?? ""],
      );
      expect(Number(multipliers.rows[0]?.count)).toBeGreaterThan(0);

      const after = await stack.app.as(stack.seeded.adminUserId, "ADMIN").get("/v1/admin/tariffs");
      const versions = bodyOf<{
        current?: { version?: number; id?: string };
        versions?: { version?: number; effectiveTo?: string | null }[];
      }>(after);
      expect(versions.current?.version).toBe((before.current?.version ?? 0) + 1);
      // The previous version was closed rather than edited: a request's frozen snapshot still points
      // at the version it was priced with (ADR-0010).
      const previous = versions.versions?.find(
        (version) => version.version === before.current?.version,
      );
      expect(previous).toBeDefined();
      expect(previous?.effectiveTo).not.toBeNull();
    } finally {
      await stopStack(stack);
    }
  });

  it("moves a dispute through the real state machine, with history and audit", async () => {
    const stack = await startStack();
    try {
      const requestId = await insertSearchingRequest(
        stack.db.client,
        stack.seeded.customerId,
        36.19,
        5.41,
      );
      // The legal path SEARCHING -> OFFERED -> ACCEPTED -> ... -> DONE. The shortest legal chain to
      // DONE that the trigger accepts:
      for (const status of ["OFFERED", "ACCEPTED", "EN_ROUTE", "ARRIVED", "IN_PROGRESS", "DONE"]) {
        await stack.db.client.query(`UPDATE service_requests SET status = $2 WHERE id = $1`, [
          requestId,
          status,
        ]);
      }
      await stack.db.client.query(
        `INSERT INTO request_ratings (request_id, customer_id, stars, report)
         VALUES ($1, $2, 2, 'the driver never arrived and the price was wrong')`,
        [requestId, stack.seeded.customerId],
      );

      const list = await stack.app
        .as(stack.seeded.moderatorUserId, "MODERATOR")
        .get("/v1/admin/disputes");
      expect(list.status).toBe(200);
      expect(
        bodyOf<{ items?: { requestId?: string }[] }>(list).items?.map((item) => item.requestId),
      ).toContain(requestId);

      const resolvedTooEarly = await stack.app
        .as(stack.seeded.moderatorUserId, "MODERATOR")
        .post(`/v1/admin/requests/${requestId}/resolve`)
        .send({ reason: "nothing to resolve" });
      expect(resolvedTooEarly.status).toBe(409);

      const opened = await stack.app
        .as(stack.seeded.moderatorUserId, "MODERATOR")
        .post(`/v1/admin/requests/${requestId}/dispute`)
        .send({ reason: "customer reported a no-show; investigating" });
      expect(opened.status).toBe(200);
      expect(bodyOf<{ status?: string }>(opened).status).toBe("DISPUTED");

      const resolved = await stack.app
        .as(stack.seeded.moderatorUserId, "MODERATOR")
        .post(`/v1/admin/requests/${requestId}/resolve`)
        .send({ reason: "provider confirmed the delay; partial refund agreed off-platform" });
      expect(resolved.status).toBe(200);
      expect(bodyOf<{ status?: string }>(resolved).status).toBe("RESOLVED");

      const timeline = await stack.db.client.query<{ to_status: string }>(
        `SELECT to_status FROM request_status_history WHERE request_id = $1 ORDER BY created_at ASC, id ASC`,
        [requestId],
      );
      const statuses = timeline.rows.map((row) => row.to_status);
      expect(statuses).toContain("DISPUTED");
      expect(statuses).toContain("RESOLVED");

      const audit = await stack.app
        .as(stack.seeded.adminUserId, "ADMIN")
        .get(`/v1/admin/audit?entityType=request&entityId=${requestId}`);
      const actions = bodyOf<{ items?: { action?: string }[] }>(audit).items?.map(
        (item) => item.action,
      );
      expect(actions).toContain("request.disputed");
      expect(actions).toContain("request.resolved");
    } finally {
      await stopStack(stack);
    }
  });

  it("lets a moderator review a document but refuses a provider status change", async () => {
    const stack = await startStack();
    try {
      const requirement = await stack.db.client.query<{ id: string }>(
        `SELECT id FROM document_requirements
          WHERE is_active AND is_required
            AND (applies_to_provider_class IS NULL OR applies_to_provider_class = 'TOW_TRUCK')
          ORDER BY id LIMIT 1`,
      );
      const document = await stack.db.client.query<{ id: string }>(
        `INSERT INTO provider_documents
           (provider_id, requirement_id, storage_key, status, expires_at)
         VALUES ($1, $2, 'integration/moderator-review.pdf', 'PENDING', now() + interval '1 year')
         RETURNING id`,
        [stack.seeded.providerB, requirement.rows[0]?.id ?? ""],
      );

      const reviewed = await stack.app
        .as(stack.seeded.moderatorUserId, "MODERATOR")
        .post(`/v1/admin/documents/${document.rows[0]?.id ?? ""}/review`)
        .send({ decision: "APPROVED" });
      expect(reviewed.status).toBe(200);

      // A reviewer must be able to OPEN the document they review. The URL is minted per request and
      // short-lived; under the test stack the in-memory adapter records it (KL-43 is the real MinIO).
      const download = await stack.app
        .as(stack.seeded.moderatorUserId, "MODERATOR")
        .post(`/v1/admin/documents/${document.rows[0]?.id ?? ""}/download-url`)
        .send({});
      expect(download.status).toBe(200);
      const downloadBody = bodyOf<{ url?: string; expiresAt?: string }>(download);
      expect(downloadBody.url).toContain("memory://download/");
      expect(downloadBody.expiresAt).toEqual(expect.any(String));

      // Opening a national-ID copy leaves a trail row: who asked, for which document. The URL is a
      // short-lived bearer credential and is deliberately not stored.
      const trail = await stack.db.client.query<{ action: string }>(
        `SELECT action FROM audit_log
          WHERE entity_id = $1 AND action = 'provider_document.download_url_issued'`,
        [document.rows[0]?.id ?? ""],
      );
      expect(trail.rowCount).toBe(1);

      const refused = await stack.app
        .as(stack.seeded.moderatorUserId, "MODERATOR")
        .post(`/v1/admin/providers/${stack.seeded.providerB}/status`)
        .send({ status: "SUSPENDED", reason: "moderator cannot suspend" });
      expect(refused.status).toBe(403);
      expect(bodyOf<{ code?: string }>(refused).code).toBe("forbidden");
    } finally {
      await stopStack(stack);
    }
  });

  it("reports coarse live positions and counts what the database holds", async () => {
    const stack = await startStack();
    try {
      const requestId = await insertSearchingRequest(
        stack.db.client,
        stack.seeded.customerId,
        36.753291,
        5.058741,
      );
      await stack.db.client.query(`UPDATE service_requests SET status = 'OFFERED' WHERE id = $1`, [
        requestId,
      ]);
      await stack.db.client.query(
        `INSERT INTO offers (request_id, provider_id, rank, status, expires_at)
         VALUES ($1, $2, 1, 'OFFERED', now() + interval '2 minutes')`,
        [requestId, stack.seeded.providerA],
      );

      const live = await stack.app
        .as(stack.seeded.moderatorUserId, "MODERATOR")
        .get("/v1/admin/live");
      expect(live.status).toBe(200);
      const body = bodyOf<{
        requests?: { requestId?: string; pickup?: { lat: number; lng: number } }[];
        providers?: { providerId?: string; position?: { lat: number; lng: number } }[];
      }>(live);
      expect(body.requests?.map((row) => row.requestId)).toContain(requestId);
      const pickup = body.requests?.find((row) => row.requestId === requestId)?.pickup;
      // Three decimals: the dashboard is no more precise than the platform's idle record.
      expect(pickup).toEqual({ lat: 36.753, lng: 5.059 });
      expect(body.providers?.map((row) => row.providerId)).toContain(stack.seeded.providerA);
      const position = body.providers?.find(
        (row) => row.providerId === stack.seeded.providerA,
      )?.position;
      expect(position).toEqual({ lat: 36.19, lng: 5.41 });

      const metrics = await stack.app
        .as(stack.seeded.moderatorUserId, "MODERATOR")
        .get("/v1/admin/metrics");
      expect(metrics.status).toBe(200);
      const counts = bodyOf<{
        requests?: Record<string, number>;
        providers?: Record<string, number>;
        openOffers?: number;
      }>(metrics);
      expect(counts.requests?.["OFFERED"]).toBe(1);
      expect(counts.providers?.["VERIFIED"]).toBe(2);
      expect(counts.openOffers).toBe(1);
    } finally {
      await stopStack(stack);
    }
  });

  it("changes a proposal band and audits it; a moderator is refused", async () => {
    const stack = await startStack();
    try {
      const listed = await stack.app
        .as(stack.seeded.adminUserId, "ADMIN")
        .get("/v1/admin/proposal-ranges");
      expect(listed.status).toBe(200);
      const ranges = bodyOf<{
        ranges: readonly { enabled: boolean; minBp: number; maxBp: number }[];
      }>(listed);
      expect(ranges.ranges.length).toBeGreaterThanOrEqual(30);
      // ADR-0018: every band ships disabled until an administrator explicitly enables it.
      expect(ranges.ranges.every((range) => range.enabled === false)).toBe(true);

      const updated = await stack.app
        .as(stack.seeded.adminUserId, "ADMIN")
        .put("/v1/admin/proposal-ranges/TYRE_CHANGE/CITADINE")
        .send({ enabled: true, minBp: 8500, maxBp: 14000 });
      expect(updated.status, JSON.stringify(updated.body)).toBe(200);
      expect(bodyOf<{ enabled: boolean; minBp: number; maxBp: number }>(updated)).toMatchObject({
        enabled: true,
        minBp: 8500,
        maxBp: 14000,
      });

      const row = await stack.db.client.query<{
        enabled: boolean;
        min_bp: number;
        max_bp: number;
      }>(
        `SELECT enabled, min_bp, max_bp FROM proposal_ranges
          WHERE service_type = 'TYRE_CHANGE' AND vehicle_class = 'CITADINE'`,
      );
      expect(row.rows[0]).toMatchObject({ enabled: true, min_bp: 8500, max_bp: 14000 });

      const audit = await stack.db.client.query<{ after: unknown }>(
        `SELECT after FROM audit_log WHERE action = 'proposal_range.updated'`,
      );
      expect(audit.rows[0]?.after).toMatchObject({
        enabled: true,
        minBp: 8500,
        maxBp: 14000,
      });

      const refused = await stack.app
        .as(stack.seeded.moderatorUserId, "MODERATOR")
        .put("/v1/admin/proposal-ranges/TYRE_CHANGE/CITADINE")
        .send({ enabled: true, minBp: 9000, maxBp: 14000 });
      expect(refused.status).toBe(403);
    } finally {
      await stopStack(stack);
    }
  }, 120_000);
});
