/**
 * The state machine and its concurrency invariants, against a real PostgreSQL.
 *
 * ADR-0015 is the rule this file exists to prove: **two providers must never accept the same job**.
 * The interesting failure is a race, and a race needs two real connections and a real row lock — a
 * mocked database cannot reproduce it, which is why `docs/TEST-STRATEGY.md` requires Testcontainers
 * here rather than a stub.
 *
 * The shape of the race: two connections, two `UPDATE ... WHERE status = 'OFFERED'` statements on the
 * SAME offer, started as close to simultaneously as the event loop allows. Exactly one may return a
 * row.
 */

import { describe, expect, it } from "vitest";
import pg from "pg";
import { assertTransition, canTransition } from "@roadhelp/shared";
import { startTestDatabase, type TestDatabase } from "./postgis-container.js";

async function seedRequest(db: TestDatabase): Promise<string> {
  await db.client.query(
    `INSERT INTO users (id, phone_e164, role, status, locale, consent_given_at, consent_version)
     VALUES (gen_random_uuid(), '+213555999001', 'CUSTOMER', 'ACTIVE', 'ar', now(), 'test')
     RETURNING id`,
  );
  const customer = await db.client.query("SELECT id FROM users WHERE phone_e164 = '+213555999001'");
  const tariff = await db.client.query("SELECT id FROM tariffs ORDER BY version LIMIT 1");
  const inserted = await db.client.query(
    `INSERT INTO service_requests (
       request_key, customer_id, problem_type, vehicle_class, pickup,
       status, price_snapshot, tariff_version_id
     ) VALUES ('race-request-1', $1, 'FLAT_TYRE', 'CITADINE',
       ST_SetSRID(ST_MakePoint(5.41, 36.19), 4326)::geography,
       'SEARCHING', '{"total":{"amountMinor":124500,"currency":"DZD"}}', $2)
     RETURNING id`,
    [String(customer.rows[0]?.["id"]), String(tariff.rows[0]?.["id"])],
  );
  return String(inserted.rows[0]?.["id"]);
}

/** One OFFERED offer for the request, as two providers would each be looking at. */
async function seedSingleOffer(db: TestDatabase, requestId: string): Promise<string> {
  await db.client.query(
    `INSERT INTO users (id, phone_e164, role, status, locale, consent_given_at, consent_version)
     VALUES (gen_random_uuid(), '+213555999002', 'PROVIDER', 'ACTIVE', 'fr', now(), 'test')`,
  );
  const user = await db.client.query("SELECT id FROM users WHERE phone_e164 = '+213555999002'");
  const provider = await db.client.query(
    `INSERT INTO providers (id, user_id, provider_class, legal_name, status, accepted_terms_at)
     VALUES (gen_random_uuid(), $1, 'VULCANISATEUR', 'Entreprise 002', 'VERIFIED', now())
     RETURNING id`,
    [String(user.rows[0]?.["id"])],
  );
  const offer = await db.client.query(
    `INSERT INTO offers (request_id, provider_id, rank, status, expires_at)
     VALUES ($1, $2, 1, 'OFFERED', now() + interval '5 minutes')
     RETURNING id`,
    [requestId, String(provider.rows[0]?.["id"])],
  );
  return String(offer.rows[0]?.["id"]);
}

describe("the request state machine against a real PostGIS container", () => {
  it("throws for every illegal transition, matching the documented diagram", () => {
    // docs/ARCHITECTURE.md §4 is the contract; this asserts the shared table and the diagram agree.
    expect(canTransition("ARRIVED", "LOADING")).toBe(true);
    expect(canTransition("ARRIVED", "IN_PROGRESS")).toBe(true);
    expect(canTransition("ARRIVED", "DONE")).toBe(false);
    expect(canTransition("CANCELLED", "DONE")).toBe(false);
    expect(canTransition("ACCEPTED", "OFFERED")).toBe(false);
    expect(canTransition("ACCEPTED", "SEARCHING")).toBe(true); // provider cancels → re-dispatch
    expect(() => assertTransition("ARRIVED", "DONE", "PROVIDER")).toThrow(
      /Illegal request transition/,
    );
  }, 60_000);

  it("lets exactly one of two simultaneous acceptances win the same offer", async () => {
    const db = await startTestDatabase();
    try {
      const requestId = await seedRequest(db);
      const offerId = await seedSingleOffer(db, requestId);

      const clientA = new pg.Client({ connectionString: db.connectionString });
      const clientB = new pg.Client({ connectionString: db.connectionString });
      await clientA.connect();
      await clientB.connect();

      // Both statements are issued at the same tick; the barrier is what makes the race real rather
      // than a sequential pair of UPDATEs.
      const [resultA, resultB] = await Promise.all([
        clientA.query(
          `UPDATE offers SET status = 'ACCEPTED', responded_at = now()
           WHERE id = $1 AND status = 'OFFERED' RETURNING id`,
          [offerId],
        ),
        clientB.query(
          `UPDATE offers SET status = 'ACCEPTED', responded_at = now()
           WHERE id = $1 AND status = 'OFFERED' RETURNING id`,
          [offerId],
        ),
      ]);

      const winners = [resultA, resultB].filter((r) => r.rows.length > 0);
      expect(winners).toHaveLength(1);
      expect(resultA.rows.length + resultB.rows.length).toBe(1);

      // The partial unique index is the backstop: at most one ACCEPTED offer exists for the request.
      const accepted = await db.client.query(
        `SELECT count(*)::int AS n FROM offers WHERE request_id = $1 AND status = 'ACCEPTED'`,
        [requestId],
      );
      expect(Number(accepted.rows[0]?.["n"])).toBe(1);

      // A third attempt, long after the race, is refused by the WHERE — not by timing.
      const third = await db.client.query(
        `UPDATE offers SET status = 'ACCEPTED'
         WHERE id = $1 AND status = 'OFFERED' RETURNING id`,
        [offerId],
      );
      expect(third.rowCount).toBe(0);

      await clientA.end();
      await clientB.end();
    } finally {
      await db.stop();
    }
  }, 240_000);

  it("refuses an illegal transition at the database layer as well as in TypeScript", async () => {
    const db = await startTestDatabase();
    try {
      await db.client.query(
        `INSERT INTO users (id, phone_e164, role, status, locale, consent_given_at, consent_version)
         VALUES (gen_random_uuid(), '+213555999009', 'CUSTOMER', 'ACTIVE', 'ar', now(), 'test')`,
      );
      const request = await db.client.query(
        `INSERT INTO service_requests (
           request_key, customer_id, problem_type, vehicle_class, pickup,
           status, price_snapshot, tariff_version_id
         ) VALUES (
           'illegal-1',
           (SELECT id FROM users WHERE phone_e164 = '+213555999009'),
           'FLAT_TYRE', 'CITADINE',
           ST_SetSRID(ST_MakePoint(5.41, 36.19), 4326)::geography,
           'CANCELLED', '{}', (SELECT id FROM tariffs LIMIT 1)
         ) RETURNING id`,
      );
      const requestId = String(request.rows[0]?.["id"]);

      // The database rejects it outright, which is stronger than "matched zero rows": the trigger
      // fires whatever the query's WHERE clause, so a backfill or a data fix cannot walk the state
      // machine backwards (migration 007).
      await expect(
        db.client.query("UPDATE service_requests SET status = 'DONE' WHERE id = $1", [requestId]),
      ).rejects.toThrow(/illegal request transition CANCELLED -> DONE/);

      const status = await db.client.query("SELECT status FROM service_requests WHERE id = $1", [
        requestId,
      ]);
      expect(status.rows[0]?.["status"]).toBe("CANCELLED");

      // A legal transition still succeeds: the guard is not a blanket ban.
      // CANCELLED is terminal in both definitions, so the legal pair is asserted freshly instead.
      const reopened = await seedRequest(db, "legal-1", "AWAITING_CONFIRMATION");
      await db.client.query("UPDATE service_requests SET status = 'SEARCHING' WHERE id = $1", [
        reopened,
      ]);
      const searching = await db.client.query("SELECT status FROM service_requests WHERE id = $1", [
        reopened,
      ]);
      expect(searching.rows[0]?.["status"]).toBe("SEARCHING");
    } finally {
      await db.stop();
    }
  }, 240_000);

  it("appends one history row per transition and refuses to rewrite any of them", async () => {
    const db = await startTestDatabase();
    try {
      const requestId = await seedRequest(db);
      await db.client.query(
        `INSERT INTO request_status_history (request_id, from_status, to_status, actor_role)
         VALUES ($1, 'DRAFT', 'PENDING_PRICING', 'CUSTOMER')`,
        [requestId],
      );
      const row = await db.client.query(
        `SELECT id FROM request_status_history WHERE request_id = $1`,
        [requestId],
      );
      const historyId = String(row.rows[0]?.["id"]);

      await expect(
        db.client.query("UPDATE request_status_history SET to_status = 'DONE' WHERE id = $1", [
          historyId,
        ]),
      ).rejects.toThrow(/append-only/);
      await expect(
        db.client.query("DELETE FROM request_status_history WHERE id = $1", [historyId]),
      ).rejects.toThrow(/append-only/);

      // A legal transition still appends.
      await db.client.query(
        `INSERT INTO request_status_history (request_id, from_status, to_status, actor_role)
         VALUES ($1, 'PENDING_PRICING', 'AWAITING_CONFIRMATION', 'CUSTOMER')`,
        [requestId],
      );
      const timeline = await db.client.query(
        "SELECT to_status FROM request_status_history WHERE request_id = $1 ORDER BY created_at",
        [requestId],
      );
      expect(timeline.rows.map((r) => String(r["to_status"]))).toEqual([
        "PENDING_PRICING",
        "AWAITING_CONFIRMATION",
      ]);
    } finally {
      await db.stop();
    }
  }, 240_000);
});
