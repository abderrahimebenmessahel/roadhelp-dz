/**
 * Idempotency, against a real PostgreSQL.
 *
 * The scenario that matters: a driver on a weak connection confirms, the response is lost, the client
 * retries with the same key. The server must return the SAME request id and never create a second
 * one — which is what makes the offline queue safe to replay.
 */

import { describe, expect, it } from "vitest";
import pg from "pg";
import { IdempotencyService } from "@roadhelp/dispatch";
import { startTestDatabase, type TestDatabase } from "./postgis-container.js";

const KEY = "idem-key-0001";

/**
 * The service over a pool this file closes.
 *
 * A pool left open past the container's stop is a socket that dies with the container, and
 * node-postgres reports that as an unhandled `error` event — which vitest counts as a failure in
 * whichever suite happened to be running. The pool is opened here, so it is closed here.
 *
 * `runOnce` is returned as a bound closure rather than a method reference, so a call site cannot
 * reference it unbound (a scoping rule the repo's lint enforces) and cannot lose the service's `this`.
 */
function idempotencyService(connectionString: string): {
  readonly runOnce: (
    key: string,
    body: () => Promise<string | null>,
    expectedCustomerId?: string | null,
  ) => Promise<{ readonly created: boolean; readonly value: string | null }>;
  readonly close: () => Promise<void>;
} {
  const pool = new pg.Pool({ connectionString });
  const service = new IdempotencyService(pool);
  return {
    runOnce: (
      key,
      body,
      expectedCustomerId,
    ): Promise<{
      readonly created: boolean;
      readonly value: string | null;
    }> => service.runOnce(key, body, expectedCustomerId),
    close: (): Promise<void> => pool.end(),
  };
}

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
      const engine = idempotencyService(db.connectionString);
      try {
        const first = await engine.runOnce(KEY, () =>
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
        const second = await engine.runOnce(KEY, () => {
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
        await engine.close();
      }
    } finally {
      await db.stop();
    }
  }, 240_000);

  it("returns one id when two callers race on the same key", async () => {
    // The weak-connection case the check-then-act cannot survive: both callers see "absent" and both
    // insert. The unique index on request_key makes only one commit, and the loser must be answered
    // with the winner's id — not a 500 and not a second request.
    const db = await startTestDatabase();
    try {
      const { customerId, tariffId } = await seedCustomerAndTariff(db);
      const engine = idempotencyService(db.connectionString);
      try {
        const concurrentKey = "idem-key-concurrent";

        const insert = (): Promise<string> =>
          db.client
            .query(
              `INSERT INTO service_requests (
                 request_key, customer_id, problem_type, vehicle_class, pickup,
                 status, price_snapshot, tariff_version_id
               ) VALUES ($1, $2, 'FLAT_TYRE', 'CITADINE',
                 ST_SetSRID(ST_MakePoint(5.41, 36.19), 4326)::geography,
                 'DRAFT', '{}', $3)
               RETURNING id`,
              [concurrentKey, customerId, tariffId],
            )
            .then((result) => String(result.rows[0]?.["id"]));

        const outcomes = await Promise.allSettled([
          engine.runOnce(concurrentKey, insert, customerId),
          engine.runOnce(concurrentKey, insert, customerId),
        ]);

        const fulfilled = outcomes.filter(
          (
            outcome,
          ): outcome is PromiseFulfilledResult<{
            readonly created: boolean;
            readonly value: string | null;
          }> => outcome.status === "fulfilled",
        );
        expect(fulfilled).toHaveLength(2);
        const created = fulfilled.filter((outcome) => outcome.value.created);
        expect(created).toHaveLength(1);
        // Both callers walk away naming the SAME request.
        expect(fulfilled[0]?.value.value).toBe(fulfilled[1]?.value.value);

        const rows = await db.client.query(
          "SELECT count(*)::int AS n FROM service_requests WHERE request_key = $1",
          [concurrentKey],
        );
        expect(Number(rows.rows[0]?.["n"])).toBe(1);
      } finally {
        await engine.close();
      }
    } finally {
      await db.stop();
    }
  }, 240_000);

  it("refuses an empty key rather than allowing an unkeyed duplicate", async () => {
    const db = await startTestDatabase();
    try {
      const engine = idempotencyService(db.connectionString);
      try {
        await expect(engine.runOnce("", () => Promise.resolve("x"))).rejects.toThrow(
          /idempotency key is required/,
        );
      } finally {
        await engine.close();
      }
    } finally {
      await db.stop();
    }
  }, 240_000);
});
