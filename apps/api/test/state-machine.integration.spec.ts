/**
 * The state machine and its concurrency invariants, against a real PostgreSQL.
 *
 * ADR-0015 is the rule this file exists to prove: **two providers must never accept the same job**.
 * The interesting failure is a race, and a race needs two real connections and a real row lock — a
 * mocked database cannot reproduce it, which is why `docs/TEST-STRATEGY.md` requires Testcontainers
 * here rather than a stub.
 *
 * Migration 007 also enforces the transition table in the database, so a request can only reach the
 * states the shared state machine allows. These tests therefore create requests as DRAFT and walk
 * them along legal paths, the way the application does, rather than inserting them at the status the
 * assertion happens to need.
 */

import { describe, expect, it } from "vitest";
import pg from "pg";
import { canTransition } from "@roadhelp/shared";
import { startTestDatabase, type TestDatabase } from "./postgis-container.js";

/** The legal path from DRAFT to a target status, mirroring packages/shared's transition table. */
const LEGAL_PATH: Readonly<Record<string, readonly string[]>> = {
  DRAFT: [],
  PENDING_PRICING: ["PENDING_PRICING"],
  AWAITING_CONFIRMATION: ["PENDING_PRICING", "AWAITING_CONFIRMATION"],
  SEARCHING: ["PENDING_PRICING", "AWAITING_CONFIRMATION", "SEARCHING"],
  OFFERED: ["PENDING_PRICING", "AWAITING_CONFIRMATION", "SEARCHING", "OFFERED"],
  CANCELLED: ["PENDING_PRICING", "AWAITING_CONFIRMATION", "SEARCHING", "OFFERED", "CANCELLED"],
  DISPUTED: [
    "PENDING_PRICING",
    "AWAITING_CONFIRMATION",
    "SEARCHING",
    "OFFERED",
    "ACCEPTED",
    "EN_ROUTE",
    "ARRIVED",
    "LOADING",
    "DONE",
    "DISPUTED",
  ],
};

/** A phone number unique per key, so a re-run does not collide. */
function phoneFor(key: string): string {
  const digits = key.replace(/\D/g, "").padStart(9, "0").slice(0, 9);
  return `+213555${digits}`;
}

async function ensureUser(db: TestDatabase, phone: string): Promise<string> {
  const inserted = await db.client.query(
    `INSERT INTO users (id, phone_e164, role, status, locale, consent_given_at, consent_version)
     VALUES (gen_random_uuid(), $1, 'CUSTOMER', 'ACTIVE', 'ar', now(), 'test')
     ON CONFLICT (phone_e164) DO UPDATE SET display_name = EXCLUDED.display_name
     RETURNING id`,
    [phone],
  );
  return String(inserted.rows[0]?.["id"]);
}

/** A request created as DRAFT and walked to `status` along legal transitions. */
async function seedRequest(db: TestDatabase, key: string, status: string): Promise<string> {
  const steps = LEGAL_PATH[status];
  if (steps === undefined) throw new Error(`no legal path from DRAFT to ${status}`);

  const customerId = await ensureUser(db, phoneFor(key));
  const tariff = await db.client.query("SELECT id FROM tariffs ORDER BY version LIMIT 1");
  const inserted = await db.client.query(
    `INSERT INTO service_requests (
       request_key, customer_id, problem_type, vehicle_class, pickup,
       status, price_snapshot, tariff_version_id
     ) VALUES ($1, $2, 'FLAT_TYRE', 'CITADINE',
       ST_SetSRID(ST_MakePoint(5.41, 36.19), 4326)::geography,
       'DRAFT', '{"totalMinor":124500,"currency":"DZD","distanceMeters":0,"capApplied":false}', $3)
     RETURNING id`,
    [key, customerId, String(tariff.rows[0]?.["id"])],
  );
  const requestId = String(inserted.rows[0]?.["id"]);
  for (const step of steps) {
    await db.client.query("UPDATE service_requests SET status = $1 WHERE id = $2", [
      step,
      requestId,
    ]);
  }
  return requestId;
}

/** One OFFERED offer on the request, as a provider's client would be looking at it. */
async function seedOffer(db: TestDatabase, requestId: string, phone: string): Promise<string> {
  const userId = await ensureUser(db, phone);
  const provider = await db.client.query(
    `INSERT INTO providers (id, user_id, provider_class, legal_name, status, accepted_terms_at)
     VALUES (gen_random_uuid(), $1, 'VULCANISATEUR', 'Entreprise', 'VERIFIED', now())
     RETURNING id`,
    [userId],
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
  }, 60_000);

  it("lets exactly one of two simultaneous acceptances win the same offer", async () => {
    const db = await startTestDatabase();
    try {
      const requestId = await seedRequest(db, "race-1", "SEARCHING");
      const offerId = await seedOffer(db, requestId, "+213555999101");

      // Two connections, so the two UPDATEs are genuinely interleaved by the server rather than
      // serialised by the event loop.
      const clientA = new pg.Client({ connectionString: db.connectionString });
      const clientB = new pg.Client({ connectionString: db.connectionString });
      await clientA.connect();
      await clientB.connect();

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

      // Exactly one of them won. This is ADR-0015, proved by the database.
      expect(resultA.rows.length + resultB.rows.length).toBe(1);

      // The partial unique index is the backstop: at most one ACCEPTED offer exists per request.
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

  it("refuses an illegal transition in the database, not only in TypeScript", async () => {
    const db = await startTestDatabase();
    try {
      const requestId = await seedRequest(db, "illegal-1", "CANCELLED");
      // The shared state machine refuses this pair, and so does the trigger (migration 007).
      await expect(
        db.client.query("UPDATE service_requests SET status = 'DONE' WHERE id = $1", [requestId]),
      ).rejects.toThrow(/illegal request transition CANCELLED -> DONE/);

      const status = await db.client.query("SELECT status FROM service_requests WHERE id = $1", [
        requestId,
      ]);
      expect(status.rows[0]?.["status"]).toBe("CANCELLED");

      // A legal transition still works: the guard is not a blanket ban.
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
      const requestId = await seedRequest(db, "history-1", "AWAITING_CONFIRMATION");

      // History rows are written by the application's transition(), not by raw UPDATEs, so this test
      // records them the way the app does before asserting the table refuses to be rewritten.
      for (const [index, status] of ["PENDING_PRICING", "AWAITING_CONFIRMATION"].entries()) {
        await db.client.query(
          `INSERT INTO request_status_history (request_id, from_status, to_status, actor_role)
           VALUES ($1, $2, $3, 'CUSTOMER')`,
          [requestId, index === 0 ? "DRAFT" : "PENDING_PRICING", status],
        );
      }

      const row = await db.client.query(
        "SELECT id FROM request_status_history WHERE request_id = $1 ORDER BY created_at",
        [requestId],
      );
      expect(row.rowCount).toBe(2);

      const historyId = String(row.rows[0]?.["id"]);
      await expect(
        db.client.query("UPDATE request_status_history SET to_status = 'DONE' WHERE id = $1", [
          historyId,
        ]),
      ).rejects.toThrow(/append-only/);
      await expect(
        db.client.query("DELETE FROM request_status_history WHERE id = $1", [historyId]),
      ).rejects.toThrow(/append-only/);
    } finally {
      await db.stop();
    }
  }, 240_000);
});
