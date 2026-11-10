/**
 * Idempotency, against a real PostgreSQL.
 *
 * The scenario that matters: a driver on a weak connection confirms, the response is lost, the client
 * retries with the same key. The server must return the SAME request id and never create a second
 * one — which is what makes the offline queue safe to replay.
 */

import { describe, expect, it } from "vitest";
import pg from "pg";
import { IdempotencyService } from "../src/dispatch/idempotency.service.js";
import { startTestDatabase, type TestDatabase } from "./postgis-container.js";

const KEY = "idem-key-0001";

async function seedCustomerAndTariff(db: TestDatabase): Promise<{
  customerId: string;
  tariffId: string;
}> {
  const customer = await db.client.query(
    `INSERT INTO users (id, phone_e164, role, status, locale)
     VALUES (gen_random_uuid(), '+213555200001', 'CUSTOMER', 'ACTIVE', 'ar')
     RETURNING id`,
  );
  const tariff = await db.client.query("SELECT id FROM tariffs ORDER BY version LIMIT 1");
  return {
    customerId: String(customer.rows[0]?.["id"]),
    tariffId: String(tariff.rows[0]?.["id"]),
  };
}

describe("idempotency against a real PostGIS container", () => {
  it("returns the same request for a replayed key and never creates a second one", async () => {
    const db = await startTestDatabase();
    try {
      const { customerId, tariffId } = await seedCustomerAndTariff(db);
      const service = new IdempotencyService(
        new pg.Pool({ connectionString: db.connectionString }),
      );

      const first = await service.runOnce(KEY, () =>
        db.client
          .query(
            `INSERT INTO service_requests (
               request_key, customer_id, problem_type, vehicle_class, pickup,
               status, price_snapshot, tariff_version_id
             ) VALUES ($1, $2, 'FLAT_TYRE', 'CITADINE',
               ST_SetSRID(ST_MakePoint(5.41, 36.19), 4326)::geography,
               'DRAFT', '{}', $3)
             RETURNING id`,
            [KEY, customerId, tariffId],
          )
          .then((result) => String(result.rows[0]?.["id"])),
      );

      // The second caller's body must never run.
      const second = await service.runOnce(KEY, () => {
        throw new Error("the body ran twice; a retry must not re-create the request");
      });

      expect(first.created).toBe(true);
      expect(second.created).toBe(false);
      expect(second.value).toBe(first.value);

      // Exactly one request row for this key.
      const rows = await db.client.query(
        "SELECT count(*)::int AS n FROM service_requests WHERE request_key = $1",
        [KEY],
      );
      expect(Number(rows.rows[0]?.["n"])).toBe(1);
    } finally {
      await db.stop();
    }
  }, 240_000);

  it("refuses an empty key rather than allowing an unkeyed duplicate", async () => {
    const db = await startTestDatabase();
    try {
      const service = new IdempotencyService(
        new pg.Pool({ connectionString: db.connectionString }),
      );
      await expect(service.runOnce("", () => Promise.resolve("x"))).rejects.toThrow(
        /idempotency key is required/,
      );
    } finally {
      await db.stop();
    }
  }, 240_000);
});
