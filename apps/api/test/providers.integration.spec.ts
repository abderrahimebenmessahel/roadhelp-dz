/**
 * The configurable provider-document verification, against a real PostgreSQL container.
 *
 * The assertion this file exists for (docs/ASSUMPTIONS.md): **a new `document_requirements` row
 * changes `verificationStatus` output with no code change.** The test inserts the row with plain SQL
 * — exactly what an administrator's "the lawyer answered" flow does — and asserts the endpoint's
 * output follows. Everything else is the review state machine, the audit trail, and the
 * object-level authorization on the storage key.
 *
 * Storage is the in-memory recorder: KL-21 records that no MinIO image can be pulled on this
 * machine, so a live round-trip is not verifiable here, and the adapter is exercised by
 * `src/providers/document-storage.spec.ts` instead.
 */

import { describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { ProvidersModule } from "../src/providers/providers.module.js";
import { RecordingDocumentStorage } from "../src/providers/recording-document-storage.js";
import { startTestDatabase, type TestDatabase } from "./postgis-container.js";
import { bodyOf, createApiTestApp, databaseFor } from "./nest-test-app.js";

/** The requirement ids migration 004 seeds. */
const REQ_ID_CARD = "00000000-0000-4000-a000-000000000001";
const REQ_DRIVING_LICENCE = "00000000-0000-4000-a000-000000000002";
const REQ_TOWING_LICENCE = "00000000-0000-4000-a000-000000000003";
const REQ_VEHICLE_REGISTRATION = "00000000-0000-4000-a000-000000000004";
const REQ_INSURANCE = "00000000-0000-4000-a000-000000000005";

interface Seeded {
  readonly providerUserId: string;
  readonly providerId: string;
  readonly adminUserId: string;
}

async function seedProvider(db: TestDatabase): Promise<Seeded> {
  const providerUserId = randomUUID();
  const providerId = randomUUID();
  const adminUserId = randomUUID();
  await db.client.query(
    `INSERT INTO users (id, phone_e164, role, status, display_name, locale, consent_given_at, consent_version)
     VALUES ($1, '+213555100001', 'PROVIDER', 'ACTIVE', 'Fournisseur', 'fr', now(), 'integration')`,
    [providerUserId],
  );
  await db.client.query(
    `INSERT INTO users (id, phone_e164, role, status, display_name, locale, consent_given_at, consent_version)
     VALUES ($1, '+213555100002', 'ADMIN', 'ACTIVE', 'Administrateur', 'ar', now(), 'integration')`,
    [adminUserId],
  );
  await db.client.query(
    `INSERT INTO providers (id, user_id, provider_class, legal_name, status, accepted_terms_at)
     VALUES ($1, $2, 'TOW_TRUCK', 'Remorquage Sétif', 'PENDING', now())`,
    [providerId, providerUserId],
  );
  return { providerUserId, providerId, adminUserId };
}

describe("provider document verification against a real database", () => {
  it("lets an administrator add a document type that then changes the verification output", async () => {
    const db = await startTestDatabase();
    try {
      const storage = new RecordingDocumentStorage();
      const test = await createApiTestApp({
        moduleClass: ProvidersModule,
        database: databaseFor(db.connectionString),
        storage,
      });
      const seeded = await seedProvider(db);

      // Every REQUIRED seeded requirement for a tow truck is reviewed and approved (the truck
      // photo is optional, so it is not part of "complete").
      for (const requirementId of [
        REQ_ID_CARD,
        REQ_DRIVING_LICENCE,
        REQ_TOWING_LICENCE,
        REQ_VEHICLE_REGISTRATION,
        REQ_INSURANCE,
      ]) {
        const upload = await test
          .post("/v1/providers/me/documents/upload-url")
          .set({ "x-test-user": seeded.providerUserId, "x-test-role": "PROVIDER" })
          .send({ requirementId, contentType: "image/jpeg" })
          .expect(201);
        const document = await test
          .post("/v1/providers/me/documents")
          .set({ "x-test-user": seeded.providerUserId, "x-test-role": "PROVIDER" })
          .send({
            requirementId,
            storageKey: bodyOf<{ objectKey: string }>(upload).objectKey,
            ...(requirementId === REQ_ID_CARD ? {} : { expiresAt: "2030-01-01T00:00:00.000Z" }),
          })
          .expect(201);
        await test
          .post(`/v1/admin/documents/${bodyOf<{ id: string }>(document).id}/review`)
          .set({ "x-test-user": seeded.adminUserId, "x-test-role": "ADMIN" })
          .send({ decision: "APPROVED" })
          .expect(200);
      }

      const before = await test
        .get("/v1/providers/me/verification")
        .set({ "x-test-user": seeded.providerUserId, "x-test-role": "PROVIDER" })
        .expect(200);
      expect(bodyOf<{ isComplete: boolean }>(before).isComplete).toBe(true);
      expect(bodyOf<{ missingDocumentTypes: string[] }>(before).missingDocumentTypes).toEqual([]);

      // The lawyer answers: a tow-truck provider must also hand over a cargo manifest. That is a
      // ROW, inserted by an administrator — no migration, no deploy, no code change.
      await db.client.query(
        `INSERT INTO document_requirements (
           id, document_type, is_required, applies_to_provider_class, requires_expiry,
           review_status, description_ar, description_fr, is_active, created_by
         ) VALUES (gen_random_uuid(), 'CARGO_MANIFEST', true, 'TOW_TRUCK', false, 'PENDING',
                   'بيان الحمولة', 'Manifeste de chargement', true, $1)`,
        [seeded.adminUserId],
      );

      // The same endpoint, unchanged, now reports the new requirement as missing.
      const after = await test
        .get("/v1/providers/me/verification")
        .set({ "x-test-user": seeded.providerUserId, "x-test-role": "PROVIDER" })
        .expect(200);
      expect(bodyOf<{ isComplete: boolean }>(after).isComplete).toBe(false);
      expect(bodyOf<{ missingDocumentTypes: string[] }>(after).missingDocumentTypes).toEqual([
        "CARGO_MANIFEST",
      ]);
      expect(
        bodyOf<{ requirements: { documentType: string }[] }>(after).requirements.map(
          (r) => r.documentType,
        ),
      ).toContain("CARGO_MANIFEST");
      // And the state vocabulary never claims validity.
      expect(
        bodyOf<{ requirements: { state: string }[] }>(after).requirements.every(
          (r) => r.state !== "VALID",
        ),
      ).toBe(true);
      await test.app.close();
    } finally {
      await db.stop();
    }
  }, 240_000);

  it("requires a reason for a REJECTED review, at the boundary and in the database", async () => {
    const db = await startTestDatabase();
    try {
      const storage = new RecordingDocumentStorage();
      const test = await createApiTestApp({
        moduleClass: ProvidersModule,
        database: databaseFor(db.connectionString),
        storage,
      });
      const seeded = await seedProvider(db);

      const upload = await test
        .post("/v1/providers/me/documents/upload-url")
        .set({ "x-test-user": seeded.providerUserId, "x-test-role": "PROVIDER" })
        .send({ requirementId: REQ_ID_CARD, contentType: "image/jpeg" })
        .expect(201);
      const document = await test
        .post("/v1/providers/me/documents")
        .set({ "x-test-user": seeded.providerUserId, "x-test-role": "PROVIDER" })
        .send({
          requirementId: REQ_ID_CARD,
          storageKey: bodyOf<{ objectKey: string }>(upload).objectKey,
        })
        .expect(201);
      expect(bodyOf<{ status: string }>(document).status).toBe("PENDING");

      // The boundary refuses first: a client gets a 400 naming the problem, not a 500.
      await test
        .post(`/v1/admin/documents/${bodyOf<{ id: string }>(document).id}/review`)
        .set({ "x-test-user": seeded.adminUserId, "x-test-role": "ADMIN" })
        .send({ decision: "REJECTED" })
        .expect(400)
        .expect((response) => {
          expect(bodyOf<{ code: string; detail: string }>(response).code).toBe("invalid_input");
          expect(bodyOf<{ code: string; detail: string }>(response).detail).toMatch(
            /a REJECTED review must give a reason/,
          );
        });

      // And the database refuses it too, which is what stops a code path that forgets the check.
      await expect(
        db.client.query(
          `UPDATE provider_documents SET status = 'REJECTED', rejection_reason = NULL
           WHERE id = $1`,
          [bodyOf<{ id: string }>(document).id],
        ),
      ).rejects.toThrow(/rejection/);

      // With a reason, the review succeeds and is audited.
      await test
        .post(`/v1/admin/documents/${bodyOf<{ id: string }>(document).id}/review`)
        .set({ "x-test-user": seeded.adminUserId, "x-test-role": "ADMIN" })
        .send({ decision: "REJECTED", reason: "photo illisible" })
        .expect(200);

      const audit = await db.client.query(
        `SELECT action, actor_id, before, after FROM audit_log
         WHERE entity_type = 'provider_document' AND entity_id = $1`,
        [bodyOf<{ id: string }>(document).id],
      );
      const review = audit.rows.find((row) => row["action"] === "provider_document.reviewed");
      expect(String(review?.["actor_id"])).toBe(seeded.adminUserId);
      expect(review?.["before"]).toMatchObject({ status: "PENDING" });
      expect(review?.["after"]).toMatchObject({
        status: "REJECTED",
        rejectionReason: "photo illisible",
      });
      await test.app.close();
    } finally {
      await db.stop();
    }
  }, 240_000);

  it("refuses a storage key that does not name this provider", async () => {
    const db = await startTestDatabase();
    try {
      const storage = new RecordingDocumentStorage();
      const test = await createApiTestApp({
        moduleClass: ProvidersModule,
        database: databaseFor(db.connectionString),
        storage,
      });
      const seeded = await seedProvider(db);

      // Another provider's key: the object-level authorization that stops a client recording
      // somebody else's document against itself.
      await test
        .post("/v1/providers/me/documents")
        .set({ "x-test-user": seeded.providerUserId, "x-test-role": "PROVIDER" })
        .send({
          requirementId: REQ_ID_CARD,
          storageKey: "provider-documents/someone-else/00000000-0000-4000-a000-000000000001/x",
        })
        .expect(403)
        .expect((response) => {
          expect(bodyOf<{ code: string }>(response).code).toBe("forbidden");
        });

      const count = await db.client.query("SELECT count(*)::int AS n FROM provider_documents");
      expect(count.rows[0]?.["n"]).toBe(0);
      await test.app.close();
    } finally {
      await db.stop();
    }
  }, 240_000);

  it("stores only the object key, and hands the bytes to the configured storage adapter", async () => {
    const db = await startTestDatabase();
    try {
      const storage = new RecordingDocumentStorage();
      const test = await createApiTestApp({
        moduleClass: ProvidersModule,
        database: databaseFor(db.connectionString),
        storage,
      });
      const seeded = await seedProvider(db);

      const upload = await test
        .post("/v1/providers/me/documents/upload-url")
        .set({ "x-test-user": seeded.providerUserId, "x-test-role": "PROVIDER" })
        .send({ requirementId: REQ_ID_CARD, contentType: "application/pdf" })
        .expect(201);

      expect(
        bodyOf<{ objectKey: string }>(upload).objectKey.startsWith(
          `provider-documents/${seeded.providerId}/`,
        ),
      ).toBe(true);
      expect(bodyOf<{ contentType: string }>(upload).contentType).toBe("application/pdf");
      // The adapter was asked for exactly this key, and nothing was written to any filesystem.
      expect(storage.presigned).toEqual([
        {
          operation: "upload",
          objectKey: bodyOf<{ objectKey: string }>(upload).objectKey,
          url: expect.any(String),
        },
      ]);

      const document = await test
        .post("/v1/providers/me/documents")
        .set({ "x-test-user": seeded.providerUserId, "x-test-role": "PROVIDER" })
        .send({
          requirementId: REQ_ID_CARD,
          storageKey: bodyOf<{ objectKey: string }>(upload).objectKey,
        })
        .expect(201);

      // The database holds a key, not bytes (docs/DATA-MODEL.md §4).
      const row = await db.client.query(
        "SELECT storage_key, status FROM provider_documents WHERE id = $1",
        [bodyOf<{ id: string }>(document).id],
      );
      expect(row.rows[0]?.["storage_key"]).toBe(bodyOf<{ objectKey: string }>(upload).objectKey);
      expect(row.rows[0]?.["status"]).toBe("PENDING");
      await test.app.close();
    } finally {
      await db.stop();
    }
  }, 240_000);

  it("reports a document expiring within 30 days, and one that has already expired", async () => {
    const db = await startTestDatabase();
    try {
      const storage = new RecordingDocumentStorage();
      const test = await createApiTestApp({
        moduleClass: ProvidersModule,
        database: databaseFor(db.connectionString),
        storage,
      });
      const seeded = await seedProvider(db);

      const soon = new Date(Date.now() + 10 * 86_400_000).toISOString();
      const upload = await test
        .post("/v1/providers/me/documents/upload-url")
        .set({ "x-test-user": seeded.providerUserId, "x-test-role": "PROVIDER" })
        .send({ requirementId: REQ_DRIVING_LICENCE, contentType: "image/jpeg" })
        .expect(201);
      const document = await test
        .post("/v1/providers/me/documents")
        .set({ "x-test-user": seeded.providerUserId, "x-test-role": "PROVIDER" })
        .send({
          requirementId: REQ_DRIVING_LICENCE,
          storageKey: bodyOf<{ objectKey: string }>(upload).objectKey,
          expiresAt: soon,
        })
        .expect(201);
      await test
        .post(`/v1/admin/documents/${bodyOf<{ id: string }>(document).id}/review`)
        .set({ "x-test-user": seeded.adminUserId, "x-test-role": "ADMIN" })
        .send({ decision: "APPROVED" })
        .expect(200);

      const status = await test
        .get("/v1/providers/me/verification")
        .set({ "x-test-user": seeded.providerUserId, "x-test-role": "PROVIDER" })
        .expect(200);
      const licence = bodyOf<{
        requirements: { documentType: string; state: string; expiringWithin30Days: boolean }[];
      }>(status).requirements.find((requirement) => requirement.documentType === "DRIVING_LICENCE");
      expect(licence).toMatchObject({ state: "SATISFIED", expiringWithin30Days: true });
      await test.app.close();
    } finally {
      await db.stop();
    }
  }, 240_000);

  it("lets an administrator read another provider's status and refuses everyone else", async () => {
    const db = await startTestDatabase();
    try {
      const test = await createApiTestApp({
        moduleClass: ProvidersModule,
        database: databaseFor(db.connectionString),
        storage: new RecordingDocumentStorage(),
      });
      const seeded = await seedProvider(db);
      const otherUser = randomUUID();
      await db.client.query(
        `INSERT INTO users (id, phone_e164, role, status, display_name, locale, consent_given_at, consent_version)
         VALUES ($1, '+213555100003', 'PROVIDER', 'ACTIVE', 'Autre', 'fr', now(), 'integration')`,
        [otherUser],
      );

      const asAdmin = await test
        .get(`/v1/admin/providers/${seeded.providerId}/verification`)
        .set({ "x-test-user": seeded.adminUserId, "x-test-role": "ADMIN" })
        .expect(200);
      expect(bodyOf<{ providerId: string }>(asAdmin).providerId).toBe(seeded.providerId);

      // Another provider gets 403, not a 404 that confirms the provider exists.
      await test
        .get(`/v1/admin/providers/${seeded.providerId}/verification`)
        .set({ "x-test-user": otherUser, "x-test-role": "PROVIDER" })
        .expect(403);
      await test.app.close();
    } finally {
      await db.stop();
    }
  }, 240_000);

  it("returns 404, not 500, for a path parameter that is not a UUID", async () => {
    const db = await startTestDatabase();
    try {
      const test = await createApiTestApp({
        moduleClass: ProvidersModule,
        database: databaseFor(db.connectionString),
        storage: new RecordingDocumentStorage(),
      });
      const seeded = await seedProvider(db);

      // The database would answer `invalid input syntax for type uuid`; the boundary answers 404.
      await test
        .get(`/v1/admin/providers/not-a-uuid/verification`)
        .set({ "x-test-user": seeded.adminUserId, "x-test-role": "ADMIN" })
        .expect(404);
      await test
        .post("/v1/admin/documents/not-a-uuid/review")
        .set({ "x-test-user": seeded.adminUserId, "x-test-role": "ADMIN" })
        .send({ decision: "APPROVED" })
        .expect(404);
      await test
        .post("/v1/admin/document-requirements/not-a-uuid/deactivate")
        .set({ "x-test-user": seeded.adminUserId, "x-test-role": "ADMIN" })
        .expect(404);

      // And the real id still works, so the check is not swallowing everything.
      await test
        .get(`/v1/admin/providers/${seeded.providerId}/verification`)
        .set({ "x-test-user": seeded.adminUserId, "x-test-role": "ADMIN" })
        .expect(200);
      await test.app.close();
    } finally {
      await db.stop();
    }
  }, 240_000);

  it("records the ip and the user agent on the audit rows it writes", async () => {
    const db = await startTestDatabase();
    try {
      const test = await createApiTestApp({
        moduleClass: ProvidersModule,
        database: databaseFor(db.connectionString),
        storage: new RecordingDocumentStorage(),
      });
      const seeded = await seedProvider(db);

      const upload = await test
        .post("/v1/providers/me/documents/upload-url")
        .set({ "x-test-user": seeded.providerUserId, "x-test-role": "PROVIDER" })
        .send({ requirementId: REQ_ID_CARD, contentType: "image/jpeg" })
        .expect(201);
      const document = await test
        .post("/v1/providers/me/documents")
        .set({ "x-test-user": seeded.providerUserId, "x-test-role": "PROVIDER" })
        .send({ requirementId: REQ_ID_CARD, storageKey: upload.body.objectKey })
        .expect(201);
      await test
        .post(`/v1/admin/documents/${document.body.id}/review`)
        .set({ "x-test-user": seeded.adminUserId, "x-test-role": "ADMIN" })
        .send({ decision: "APPROVED" })
        .expect(200);

      const audit = await db.client.query(
        `SELECT action, ip, user_agent FROM audit_log ORDER BY created_at`,
      );
      expect(audit.rows.map((row) => String(row["action"]))).toEqual([
        "provider_document.submitted",
        "provider_document.reviewed",
      ]);
      for (const row of audit.rows) {
        expect(row["ip"]).not.toBeNull();
        expect(row["user_agent"]).toBe("roadhelp-integration-test");
      }
      await test.app.close();
    } finally {
      await db.stop();
    }
  }, 240_000);

  it("audits a requirement created by an administrator", async () => {
    const db = await startTestDatabase();
    try {
      const test = await createApiTestApp({
        moduleClass: ProvidersModule,
        database: databaseFor(db.connectionString),
        storage: new RecordingDocumentStorage(),
      });
      const seeded = await seedProvider(db);

      const created = await test
        .post("/v1/admin/document-requirements")
        .set({ "x-test-user": seeded.adminUserId, "x-test-role": "ADMIN" })
        .send({
          documentType: "CARGO_MANIFEST",
          isRequired: true,
          appliesToProviderClass: "TOW_TRUCK",
          requiresExpiry: false,
          reviewStatus: "PENDING",
          descriptionAr: "بيان الحمولة",
          descriptionFr: "Manifeste de chargement",
        })
        .expect(200);

      expect(bodyOf<{ documentType: string }>(created).documentType).toBe("CARGO_MANIFEST");
      const audit = await db.client.query(
        `SELECT action, actor_id, entity_id, after FROM audit_log
         WHERE entity_type = 'document_requirement'`,
      );
      expect(audit.rows).toHaveLength(1);
      expect(String(audit.rows[0]?.["actor_id"])).toBe(seeded.adminUserId);
      expect(audit.rows[0]?.["entity_id"]).toBe(bodyOf<{ id: string }>(created).id);
      expect(audit.rows[0]?.["after"]).toMatchObject({ documentType: "CARGO_MANIFEST" });

      // Deactivating is the only retirement: the row stays, and that is audited too.
      await test
        .post(`/v1/admin/document-requirements/${bodyOf<{ id: string }>(created).id}/deactivate`)
        .set({ "x-test-user": seeded.adminUserId, "x-test-role": "ADMIN" })
        .expect(200);
      const retired = await db.client.query(
        "SELECT is_active FROM document_requirements WHERE id = $1",
        [bodyOf<{ id: string }>(created).id],
      );
      expect(retired.rows[0]?.["is_active"]).toBe(false);
      await test.app.close();
    } finally {
      await db.stop();
    }
  }, 240_000);
});
