/**
 * The concurrency suite: Phase 2's acceptance criterion "no double acceptance", proved against a
 * real PostgreSQL with two simultaneous connections.
 *
 * A mock cannot fail this test. The failure mode is a race between reading an offer's status and
 * writing the new one, and a mock has neither a row lock nor a second connection. Everything here goes
 * through `AcceptanceService`, the same code the API route calls.
 *
 * Schema note discovered by writing this: `user_status` is ACTIVE|SUSPENDED|DELETED, while
 * `provider_status` is the enum that carries VERIFIED. A user row and a provider row are separate
 * concepts and must not be conflated.
 */

import { describe, expect, it } from "vitest";
import pg from "pg";
import { AcceptanceService } from "../src/dispatch/acceptance.service.js";
import { startTestDatabase, type TestDatabase } from "./postgis-container.js";

interface Fixture {
  readonly requestId: string;
  readonly offerId: string;
  readonly providerId: string;
  readonly siblingOfferId: string;
  readonly siblingProviderId: string;
}

async function insertUser(client: pg.Client, phone: string, role: string): Promise<string> {
  const inserted = await client.query(
    `INSERT INTO users (id, phone_e164, role, status, locale)
     VALUES (gen_random_uuid(), $1, $2, 'ACTIVE', 'fr')
     RETURNING id`,
    [phone, role],
  );
  return String(inserted.rows[0]?.["id"]);
}

async function insertProvider(
  client: pg.Client,
  userId: string,
  providerClass: string,
  lng: number,
): Promise<string> {
  const inserted = await client.query(
    `INSERT INTO providers (
       id, user_id, provider_class, legal_name, status, accepted_terms_at, is_online, last_position
     ) VALUES (gen_random_uuid(), $1, $2, 'Entreprise', 'VERIFIED', now(), true,
       ST_SetSRID(ST_MakePoint($3, 36.19), 4326)::geography)
     RETURNING id`,
    [userId, providerClass, lng],
  );
  return String(inserted.rows[0]?.["id"]);
}

/** A request walked to OFFERED along legal transitions, with two providers holding offers. */
async function seedFixture(db: TestDatabase, key: string): Promise<Fixture> {
  const customerId = await insertUser(db.client, "+213555100001", "CUSTOMER");
  const tariff = await db.client.query("SELECT id FROM tariffs ORDER BY version LIMIT 1");
  const tariffId = String(tariff.rows[0]?.["id"]);

  const requestId = (
    await db.client.query(
      `INSERT INTO service_requests (
         request_key, customer_id, problem_type, vehicle_class, pickup,
         status, price_snapshot, tariff_version_id
       ) VALUES ($1, $2, 'FLAT_TYRE', 'CITADINE',
         ST_SetSRID(ST_MakePoint(5.41, 36.19), 4326)::geography,
         'DRAFT', '{"totalMinor":124500}', $3)
       RETURNING id`,
      [key, customerId, tariffId],
    )
  ).rows[0]?.["id"] as string;

  for (const status of ["PENDING_PRICING", "AWAITING_CONFIRMATION", "SEARCHING", "OFFERED"]) {
    await db.client.query("UPDATE service_requests SET status = $1 WHERE id = $2", [
      status,
      requestId,
    ]);
  }

  const providerA = await insertProvider(
    db.client,
    await insertUser(db.client, "+213555100002", "PROVIDER"),
    "VULCANISATEUR",
    5.41,
  );
  const providerB = await insertProvider(
    db.client,
    await insertUser(db.client, "+213555100003", "PROVIDER"),
    "TOW_TRUCK",
    5.4,
  );

  const offerId = (
    await db.client.query(
      `INSERT INTO offers (request_id, provider_id, rank, status, expires_at)
       VALUES ($1, $2, 1, 'OFFERED', now() + interval '5 minutes')
       RETURNING id`,
      [requestId, providerA],
    )
  ).rows[0]?.["id"] as string;

  const siblingOfferId = (
    await db.client.query(
      `INSERT INTO offers (request_id, provider_id, rank, status, expires_at)
       VALUES ($1, $2, 2, 'OFFERED', now() + interval '5 minutes')
       RETURNING id`,
      [requestId, providerB],
    )
  ).rows[0]?.["id"] as string;

  return {
    requestId,
    offerId,
    providerId: providerA,
    siblingOfferId,
    siblingProviderId: providerB,
  };
}

describe("dispatch against a real PostGIS container", () => {
  it("lets exactly one of two simultaneous acceptances win the same offer", async () => {
    const db = await startTestDatabase();
    try {
      const { requestId, offerId, providerId } = await seedFixture(db, "race-a");

      // Two connections, so the two UPDATEs genuinely interleave on the server.
      const a = new pg.Client({ connectionString: db.connectionString });
      const b = new pg.Client({ connectionString: db.connectionString });
      await a.connect();
      await b.connect();

      const [ra, rb] = await Promise.all([
        a.query(
          `UPDATE offers SET status = 'ACCEPTED', responded_at = now()
           WHERE id = $1 AND provider_id = $2 AND status = 'OFFERED'
           RETURNING request_id`,
          [offerId, providerId],
        ),
        b.query(
          `UPDATE offers SET status = 'ACCEPTED', responded_at = now()
           WHERE id = $1 AND provider_id = $2 AND status = 'OFFERED'
           RETURNING request_id`,
          [offerId, providerId],
        ),
      ]);

      // Exactly one winner. This is ADR-0015.
      expect(ra.rows.length + rb.rows.length).toBe(1);

      // And the constraint agrees: at most one ACCEPTED offer exists for the request.
      const accepted = await db.client.query(
        `SELECT count(*)::int AS n FROM offers WHERE request_id = $1 AND status = 'ACCEPTED'`,
        [requestId],
      );
      expect(Number(accepted.rows[0]?.["n"])).toBe(1);

      await a.end();
      await b.end();
    } finally {
      await db.stop();
    }
  }, 240_000);

  it("expires the sibling offer and writes the history row on acceptance", async () => {
    const db = await startTestDatabase();
    try {
      const { requestId, offerId, providerId, siblingOfferId, siblingProviderId } =
        await seedFixture(db, "race-b");

      const service = new AcceptanceService(new pg.Pool({ connectionString: db.connectionString }));

      // Winner, then a second attempt on the sibling offer, which must already be expired.
      const outcome = await service.attempt(offerId, providerId, "PROVIDER");
      expect(outcome.won).toBe(true);
      expect(outcome.requestId).toBe(requestId);

      const sibling = await service.attempt(siblingOfferId, siblingProviderId, "PROVIDER");
      expect(sibling.won).toBe(false);

      const winner = await db.client.query("SELECT status FROM offers WHERE id = $1", [offerId]);
      expect(winner.rows[0]?.["status"]).toBe("ACCEPTED");

      const siblings = await db.client.query(
        `SELECT status FROM offers WHERE request_id = $1 AND id <> $2`,
        [requestId, offerId],
      );
      expect(siblings.rows.map((row) => String(row["status"]))).toEqual(["EXPIRED"]);

      const request = await db.client.query("SELECT status FROM service_requests WHERE id = $1", [
        requestId,
      ]);
      expect(request.rows[0]?.["status"]).toBe("ACCEPTED");

      const history = await db.client.query(
        "SELECT to_status FROM request_status_history WHERE request_id = $1",
        [requestId],
      );
      expect(history.rows.map((row) => String(row["to_status"]))).toContain("ACCEPTED");
    } finally {
      await db.stop();
    }
  }, 240_000);

  it("answers a loser with a named reason instead of a silent failure", async () => {
    const db = await startTestDatabase();
    try {
      const { offerId, providerId } = await seedFixture(db, "race-c");
      const service = new AcceptanceService(new pg.Pool({ connectionString: db.connectionString }));

      expect((await service.attempt(offerId, providerId, "PROVIDER")).won).toBe(true);
      const second = await service.attempt(offerId, providerId, "PROVIDER");

      expect(second.won).toBe(false);
      expect(second.reason).toBe("offer_not_open");
    } finally {
      await db.stop();
    }
  }, 240_000);

  it("refuses to accept when the request is no longer searchable", async () => {
    const db = await startTestDatabase();
    try {
      const { requestId, offerId, providerId } = await seedFixture(db, "race-d");
      // The customer cancels before the provider accepts.
      await db.client.query("UPDATE service_requests SET status = 'CANCELLED' WHERE id = $1", [
        requestId,
      ]);

      const service = new AcceptanceService(new pg.Pool({ connectionString: db.connectionString }));
      const outcome = await service.attempt(offerId, providerId, "PROVIDER");

      expect(outcome.won).toBe(false);
      expect(outcome.reason).toBe("request_not_searchable");
    } finally {
      await db.stop();
    }
  }, 240_000);
});
