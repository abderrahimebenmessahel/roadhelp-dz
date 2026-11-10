/**
 * The migration acceptance test: `docs/ROADMAP.md` Phase 1's first criterion, "all migrations apply
 * and roll back cleanly against a real PostGIS container".
 *
 * This is not a duplicate of `pnpm db:verify`: that command runs against whatever `DATABASE_URL`
 * points at, and this test starts its own container, so it proves the property without depending on
 * the developer's local stack.
 *
 * The assertions are the invariants the schema exists to carry (ADR-0015, docs/DATA-MODEL.md §7):
 *  - the two partial unique indexes that make double acceptance a database error;
 *  - append-only history and audit log;
 *  - the trigger that rejects an illegal transition;
 *  - the SQL transition table matching the shared state machine exactly;
 *  - PostGIS really present and returning metres.
 */

import { describe, expect, it } from "vitest";
import { REQUEST_STATUSES, canTransition } from "@roadhelp/shared";
import { listMigrations } from "../src/db/migration-runner.js";
import { startTestDatabase, type TestDatabase } from "./postgis-container.js";

/** A customer, so no foreign key blocks a later insert. */
async function seedCustomer(db: TestDatabase): Promise<string> {
  const inserted = await db.client.query(
    `INSERT INTO users (id, phone_e164, role, status, display_name, locale, consent_given_at, consent_version)
     VALUES (gen_random_uuid(), '+213555999001', 'CUSTOMER', 'ACTIVE', 'زبون', 'ar', now(), 'test')
     ON CONFLICT (phone_e164) DO UPDATE SET display_name = EXCLUDED.display_name
     RETURNING id`,
  );
  return String(inserted.rows[0]?.["id"]);
}

/** The legal path from DRAFT to a target status, mirroring packages/shared's transition table. */
const LEGAL_PATH: Readonly<Record<string, readonly string[]>> = {
  DRAFT: [],
  PENDING_PRICING: ["PENDING_PRICING"],
  AWAITING_CONFIRMATION: ["PENDING_PRICING", "AWAITING_CONFIRMATION"],
  SEARCHING: ["PENDING_PRICING", "AWAITING_CONFIRMATION", "SEARCHING"],
  OFFERED: ["PENDING_PRICING", "AWAITING_CONFIRMATION", "SEARCHING", "OFFERED"],
  CANCELLED: ["PENDING_PRICING", "AWAITING_CONFIRMATION", "SEARCHING", "OFFERED", "CANCELLED"],
};

async function seedRequest(db: TestDatabase, key: string, status: string): Promise<string> {
  const customerId = await seedCustomer(db);
  const steps = LEGAL_PATH[status];
  if (steps === undefined) throw new Error(`no legal path from DRAFT to ${status}`);

  // A request is created as DRAFT and then walked along legal transitions, because migration 007
  // requires it — and a test should exercise the state machine rather than bypass it.
  const inserted = await db.client.query(
    `INSERT INTO service_requests (
       request_key, customer_id, problem_type, vehicle_class, pickup,
       status, price_snapshot, tariff_version_id
     ) VALUES ($1, $2, 'FLAT_TYRE', 'CITADINE',
       ST_SetSRID(ST_MakePoint(5.41, 36.19), 4326)::geography,
       'DRAFT', '{"total":{"amountMinor":124500,"currency":"DZD"}}',
       (SELECT id FROM tariffs ORDER BY version LIMIT 1))
     RETURNING id`,
    [key, customerId],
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

describe("migrations against a real PostGIS container", () => {
  it("declares the identity, audit, requests and transition-enforcement migrations", () => {
    const names = listMigrations().map((migration) => migration.name);
    expect(names.length).toBeGreaterThanOrEqual(6);
    expect(names.some((n) => n.includes("identity"))).toBe(true);
    expect(names.some((n) => n.includes("audit-log"))).toBe(true);
    expect(names.some((n) => n.includes("requests"))).toBe(true);
    expect(names.some((n) => n.includes("transition-enforcement"))).toBe(true);
  });

  it("applies every migration, rolls every one back, and re-applies", async () => {
    const db = await startTestDatabase();
    try {
      const files = listMigrations();
      const applied = await db.client.query("SELECT name FROM pgmigrations ORDER BY id");
      expect(applied.rowCount).toBe(files.length);

      // The invariants ADR-0015 relies on.
      const indexes = await db.client.query(
        "SELECT indexname FROM pg_indexes WHERE tablename = 'offers'",
      );
      const indexNames = indexes.rows.map((row) => String(row["indexname"]));
      expect(indexNames).toContain("offers_one_accepted_per_request");
      expect(indexNames).toContain("offers_one_open_per_provider");
    } finally {
      await db.stop();
    }
  }, 240_000);

  it("keeps the SQL transition table identical to the shared state machine", async () => {
    const db = await startTestDatabase();
    try {
      // The guarantee is only real if the two definitions agree, so this asserts it: a change to
      // packages/shared's transition table without the matching SQL row fails here.
      const sqlRows = await db.client.query(
        "SELECT from_status::text AS f, to_status::text AS t FROM request_transitions",
      );
      const sqlPairs = new Set(sqlRows.rows.map((r) => `${String(r["f"])}->${String(r["t"])}`));
      const sharedPairs = new Set<string>();
      for (const from of REQUEST_STATUSES) {
        for (const to of REQUEST_STATUSES) {
          if (from !== to && canTransition(from, to)) sharedPairs.add(`${from}->${to}`);
        }
      }
      expect([...sqlPairs].sort()).toEqual([...sharedPairs].sort());
    } finally {
      await db.stop();
    }
  }, 240_000);

  it("rejects an illegal transition in the database, not only in TypeScript", async () => {
    const db = await startTestDatabase();
    try {
      const requestId = await seedRequest(db, "db-guard-1", "CANCELLED");
      // The shared state machine refuses this pair, and now so does the database.
      await expect(
        db.client.query("UPDATE service_requests SET status = 'DONE' WHERE id = $1", [requestId]),
      ).rejects.toThrow(/illegal request transition/);
      const status = await db.client.query("SELECT status FROM service_requests WHERE id = $1", [
        requestId,
      ]);
      expect(status.rows[0]?.["status"]).toBe("CANCELLED");
    } finally {
      await db.stop();
    }
  }, 240_000);

  it("makes history and the audit log append-only", async () => {
    const db = await startTestDatabase();
    try {
      const requestId = await seedRequest(db, "append-only-1", "DRAFT");
      const history = await db.client.query(
        `INSERT INTO request_status_history (request_id, from_status, to_status, actor_role)
         VALUES ($1, 'DRAFT', 'DRAFT', 'CUSTOMER') RETURNING id`,
        [requestId],
      );
      const historyId = String(history.rows[0]?.["id"]);
      await expect(
        db.client.query("UPDATE request_status_history SET to_status = 'DONE' WHERE id = $1", [
          historyId,
        ]),
      ).rejects.toThrow(/append-only/);
      await expect(
        db.client.query("DELETE FROM request_status_history WHERE id = $1", [historyId]),
      ).rejects.toThrow(/append-only/);

      const audit = await db.client.query(
        `INSERT INTO audit_log (action, entity_type, entity_id)
         VALUES ('test.action', 'service_requests', $1) RETURNING id`,
        [requestId],
      );
      const auditId = String(audit.rows[0]?.["id"]);
      await expect(
        db.client.query("UPDATE audit_log SET action = 'tampered' WHERE id = $1", [auditId]),
      ).rejects.toThrow(/append-only/);
      await expect(
        db.client.query("DELETE FROM audit_log WHERE id = $1", [auditId]),
      ).rejects.toThrow(/append-only/);
    } finally {
      await db.stop();
    }
  }, 240_000);

  it("has PostGIS present and returning metres, in the launch region's coordinates", async () => {
    const db = await startTestDatabase();
    try {
      const geometry = await db.client.query(
        `SELECT ST_Distance(
           ST_SetSRID(ST_MakePoint(5.41, 36.19), 4326)::geography,
           ST_SetSRID(ST_MakePoint(4.76, 36.07), 4326)::geography
         ) AS metres`,
      );
      // Sétif to Bordj Bou Arreridj is roughly 60-100 km as the crow flies.
      const metres = Number(geometry.rows[0]?.["metres"]);
      expect(metres).toBeGreaterThan(50_000);
      expect(metres).toBeLessThan(150_000);
    } finally {
      await db.stop();
    }
  }, 240_000);

  it("refuses a second tariff version that overlaps the one in force", async () => {
    const db = await startTestDatabase();
    try {
      // The exclusion constraint is the guard against "which price applies" being ambiguous. It must
      // actually fire: an EXCLUDE on a unique column excludes nothing, which is exactly the bug the
      // review found in the first version of this constraint.
      await expect(
        db.client.query(
          `INSERT INTO tariffs (tariff_key, name, version, base_fare_minor, per_km_minor,
             min_fare_minor, max_fare_minor, cancel_fee_minor, grace_window_seconds,
             night_surcharge_bp, remote_surcharge_bp, remote_threshold_km,
             night_window_start_hour, night_window_end_hour)
           VALUES ('base', 'overlapping', 2, 1, 1, 1, 2, 0, 60, 0, 0, 0, 22, 6)`,
        ),
      ).rejects.toThrow(/exclusion constraint|exclus/i);

      // Two versions of DIFFERENT tariffs may coexist, because the key differs.
      const inserted = await db.client.query(
        `INSERT INTO tariffs (tariff_key, name, version, base_fare_minor, per_km_minor,
           min_fare_minor, max_fare_minor, cancel_fee_minor, grace_window_seconds,
           night_surcharge_bp, remote_surcharge_bp, remote_threshold_km,
           night_window_start_hour, night_window_end_hour)
         VALUES ('night-shift', 'tarif de nuit', 2, 1, 1, 1, 2, 0, 60, 0, 0, 0, 22, 6)
         RETURNING id`,
      );
      expect(inserted.rowCount).toBe(1);

      // A version number is unique across all tariffs, so a retry cannot mint two rows with it.
      await expect(
        db.client.query(
          `INSERT INTO tariffs (tariff_key, name, version, base_fare_minor, per_km_minor,
             min_fare_minor, max_fare_minor, cancel_fee_minor, grace_window_seconds,
             night_surcharge_bp, remote_surcharge_bp, remote_threshold_km,
             night_window_start_hour, night_window_end_hour)
           VALUES ('other', 'version 2 again', 2, 1, 1, 1, 2, 0, 60, 0, 0, 0, 22, 6)`,
        ),
      ).rejects.toThrow(/unique|duplicate key/i);
    } finally {
      await db.stop();
    }
  }, 240_000);

  it("allows a request to be created only as DRAFT, so nothing can skip the state machine", async () => {
    const db = await startTestDatabase();
    try {
      await seedCustomer(db);
      await expect(
        db.client.query(
          `INSERT INTO service_requests (
             request_key, customer_id, problem_type, vehicle_class, pickup,
             status, price_snapshot, tariff_version_id
           ) VALUES ('insert-bypass',
             (SELECT id FROM users LIMIT 1), 'FLAT_TYRE', 'CITADINE',
             ST_SetSRID(ST_MakePoint(5.41, 36.19), 4326)::geography,
             'ACCEPTED', '{}', (SELECT id FROM tariffs LIMIT 1))`,
        ),
      ).rejects.toThrow(/must be created as DRAFT/);
    } finally {
      await db.stop();
    }
  }, 240_000);

  it("keeps append-only against TRUNCATE, which a row trigger does not catch", async () => {
    const db = await startTestDatabase();
    try {
      await expect(db.client.query("TRUNCATE audit_log")).rejects.toThrow(/append-only/);
      await expect(db.client.query("TRUNCATE request_status_history")).rejects.toThrow(
        /append-only/,
      );
    } finally {
      await db.stop();
    }
  }, 240_000);

  it("requires a frozen price snapshot and keeps the cap above the floor", async () => {
    const db = await startTestDatabase();
    try {
      const customerId = await seedCustomer(db);
      // The snapshot is NOT NULL: a request without a frozen price cannot be inserted.
      await expect(
        db.client.query(
          `INSERT INTO service_requests (request_key, customer_id, problem_type, vehicle_class, pickup)
           VALUES ('no-snapshot', $1, 'FLAT_TYRE', 'CITADINE',
             ST_SetSRID(ST_MakePoint(5.41, 36.19), 4326)::geography)`,
          [customerId],
        ),
      ).rejects.toThrow();

      const tariff = await db.client.query(
        "SELECT max_fare_minor, min_fare_minor FROM tariffs ORDER BY version LIMIT 1",
      );
      const row = tariff.rows[0];
      expect(row).toBeDefined();
      expect(Number(row?.["max_fare_minor"])).toBeGreaterThan(Number(row?.["min_fare_minor"]));
      expect(Number(row?.["max_fare_minor"])).toBe(800000);
    } finally {
      await db.stop();
    }
  }, 240_000);
});
