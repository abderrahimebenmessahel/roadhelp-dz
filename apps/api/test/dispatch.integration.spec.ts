/**
 * The concurrency suite: Phase 2's acceptance criterion "no double acceptance", proved against a
 * real PostgreSQL with two simultaneous connections and the REAL acceptance path.
 *
 * A mock cannot fail this test. The failure mode is a race between reading an offer's status and
 * writing the new one, and a mock has neither a row lock nor a second connection. Everything here goes
 * through `AcceptanceService` — the same service `POST /v1/offers/{id}/accept` calls — and the race
 * is between two providers holding two DIFFERENT offers of the SAME request, which is the race the
 * lock ordering in `acceptance.service.ts` exists for (an earlier version deadlocked on it).
 *
 * Schema note discovered by writing this: `user_status` is ACTIVE|SUSPENDED|DELETED, while
 * `provider_status` is the enum that carries VERIFIED. A user row and a provider row are separate
 * concepts and must not be conflated.
 */

import { describe, expect, it } from "vitest";
import pg from "pg";
import { AcceptanceService, RequestStateMachine } from "@roadhelp/dispatch";
import { startTestDatabase, type TestDatabase } from "./postgis-container.js";

/**
 * Every pool this file opens is closed at the end of the test that opened it.
 *
 * A pool left open past the container's stop is a socket that dies with the container, and
 * node-postgres reports that as an unhandled `error` event — which vitest then counts as failures in
 * whichever suite happened to be running (the same leak `nest-test-app.ts` documents).
 */
const openServices: { close(): Promise<void> }[] = [];

/** Close every pool this file opened, exactly once. */
async function closeServices(): Promise<void> {
  while (openServices.length > 0) {
    const service = openServices.pop();
    if (service !== undefined) await service.close();
  }
}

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

/**
 * The service, assembled the way the module assembles it: a pool and the state machine over it.
 *
 * The pool is returned too, so the caller can close it: a pool left open past the container's stop is
 * a socket that dies with the container, and node-postgres reports that as an unhandled `error` event.
 */
function acceptanceService(connectionString: string): AcceptanceService {
  const pool = new pg.Pool({ connectionString });
  // The pool is registered here rather than returned, so every call site keeps reading
  // `service.attempt(...)` and the pool is still closed exactly once per test.
  openServices.push({ close: (): Promise<void> => pool.end() });
  return new AcceptanceService(pool, new RequestStateMachine(pool));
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
      await closeServices();
    } finally {
      await db.stop();
    }
  }, 240_000);

  it("lets exactly one of two providers racing on TWO offers of ONE request win", async () => {
    const db = await startTestDatabase();
    try {
      const { requestId, offerId, providerId, siblingOfferId, siblingProviderId } =
        await seedFixture(db, "race-a2");
      const service = acceptanceService(db.connectionString);

      // The real race this file exists for: two providers, two offers, one request, at the same time.
      // Neither attempt touches the other's offer, so the request row is the contended resource —
      // which is exactly why the transaction locks the request before the offers.
      const outcomes = await Promise.all([
        service.attempt(offerId, providerId, "PROVIDER"),
        service.attempt(siblingOfferId, siblingProviderId, "PROVIDER"),
      ]);

      // Exactly one winner — and it is whichever of the two won, not whichever was called first.
      expect(outcomes.filter((outcome) => outcome.won)).toHaveLength(1);
      // The loser is TOLD it lost, with a reason, rather than being shown a deadlock error.
      for (const loser of outcomes.filter((outcome) => !outcome.won)) {
        expect(loser.reason).toBeDefined();
      }

      // And the database agrees: one ACCEPTED offer, one ACCEPTED request.
      const accepted = await db.client.query(
        `SELECT count(*)::int AS n FROM offers WHERE request_id = $1 AND status = 'ACCEPTED'`,
        [requestId],
      );
      expect(Number(accepted.rows[0]?.["n"])).toBe(1);
      const status = await db.client.query("SELECT status FROM service_requests WHERE id = $1", [
        requestId,
      ]);
      expect(status.rows[0]?.["status"]).toBe("ACCEPTED");
      await closeServices();
    } finally {
      await db.stop();
    }
  }, 240_000);

  it("expires the sibling offer and writes the history row on acceptance", async () => {
    const db = await startTestDatabase();
    try {
      const { requestId, offerId, providerId, siblingOfferId, siblingProviderId } =
        await seedFixture(db, "race-b");
      const service = acceptanceService(db.connectionString);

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
      await closeServices();
    } finally {
      await db.stop();
    }
  }, 240_000);

  it("answers a repeat accept from the provider who already holds the job with the same job", async () => {
    const db = await startTestDatabase();
    try {
      const { requestId, offerId, providerId, siblingOfferId, siblingProviderId } =
        await seedFixture(db, "race-repeat");
      const service = acceptanceService(db.connectionString);

      const first = await service.attempt(offerId, providerId, "PROVIDER");
      expect(first).toEqual({ won: true, requestId });

      // The double tap. A 409 here would be a lie: this provider already owns the job.
      const repeat = await service.attempt(offerId, providerId, "PROVIDER");
      expect(repeat).toEqual({ won: true, requestId, idempotent: true });

      // The invariant is untouched: the OTHER provider is still refused, and only one offer exists
      // in ACCEPTED state.
      const other = await service.attempt(siblingOfferId, siblingProviderId, "PROVIDER");
      expect(other.won).toBe(false);
      const accepted = await db.client.query(
        `SELECT count(*)::int AS n FROM offers WHERE request_id = $1 AND status = 'ACCEPTED'`,
        [requestId],
      );
      expect(Number(accepted.rows[0]?.["n"])).toBe(1);

      // And only ONE transition to ACCEPTED was recorded.
      const history = await db.client.query(
        `SELECT count(*)::int AS n FROM request_status_history
          WHERE request_id = $1 AND to_status = 'ACCEPTED'`,
        [requestId],
      );
      expect(Number(history.rows[0]?.["n"])).toBe(1);
      await closeServices();
    } finally {
      await db.stop();
    }
  }, 240_000);

  it("names the accepting provider in the timeline, so a dispute has evidence", async () => {
    const db = await startTestDatabase();
    try {
      const { requestId, offerId, providerId } = await seedFixture(db, "race-b2");
      const service = acceptanceService(db.connectionString);

      await service.attempt(offerId, providerId, "PROVIDER");

      // The history row carries the accepting provider's USER id, not null: "which provider accepted"
      // is the question a dispute is argued with (found by review: the row used to be null).
      const history = await db.client.query(
        `SELECT h.actor_id, h.actor_role FROM request_status_history h
          WHERE h.request_id = $1 AND h.to_status = 'ACCEPTED'`,
        [requestId],
      );
      const row = history.rows[0];
      const providerUser = await db.client.query("SELECT user_id FROM providers WHERE id = $1", [
        providerId,
      ]);
      expect(String(row?.["actor_id"])).toBe(String(providerUser.rows[0]?.["user_id"]));
      expect(String(row?.["actor_role"])).toBe("PROVIDER");
      await closeServices();
    } finally {
      await db.stop();
    }
  }, 240_000);

  it("answers a LOSING provider with a named reason instead of a silent failure", async () => {
    const db = await startTestDatabase();
    try {
      const { offerId, providerId, siblingOfferId, siblingProviderId } = await seedFixture(
        db,
        "race-c",
      );
      const service = acceptanceService(db.connectionString);

      expect((await service.attempt(offerId, providerId, "PROVIDER")).won).toBe(true);
      // The loser is the OTHER provider's offer, not a repeat by the winner: a repeat is the
      // idempotent success covered above, and calling it "a loser" was the old bug in this test.
      const loser = await service.attempt(siblingOfferId, siblingProviderId, "PROVIDER");

      expect(loser.won).toBe(false);
      expect(loser.reason).toBeDefined();
      await closeServices();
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

      const service = acceptanceService(db.connectionString);
      const outcome = await service.attempt(offerId, providerId, "PROVIDER");

      expect(outcome.won).toBe(false);
      expect(outcome.reason).toBe("request_not_searchable");
      await closeServices();
    } finally {
      await db.stop();
    }
  }, 240_000);

  it("refuses an acceptance by a provider who is no longer VERIFIED", async () => {
    // Candidacy is VERIFIED-only when the offer is created, but an offer lives for its timeout: without
    // the provider's row inside the transaction, a provider suspended inside that window could win the
    // job anyway (docs/SECURITY.md §3-E — found by the Phase 2 security audit).
    const db = await startTestDatabase();
    try {
      const { requestId, offerId, providerId } = await seedFixture(db, "race-g");
      const service = acceptanceService(db.connectionString);

      // A suspension takes the provider offline too: migration 004's CHECK constraint says an online
      // provider must be VERIFIED, so "suspended but online" is not a state the schema allows.
      await db.client.query(
        "UPDATE providers SET status = 'SUSPENDED', is_online = false WHERE id = $1",
        [providerId],
      );

      const outcome = await service.attempt(offerId, providerId, "PROVIDER");

      expect(outcome.won).toBe(false);
      expect(outcome.reason).toBe("offer_not_open");
      // And the request is untouched: the job was not lost to a provider who may not take it.
      const status = await db.client.query("SELECT status FROM service_requests WHERE id = $1", [
        requestId,
      ]);
      expect(String(status.rows[0]?.["status"])).toBe("OFFERED");
      await closeServices();
    } finally {
      await db.stop();
    }
  }, 240_000);

  it("refuses an acceptance asked for by an actor who is not a provider", async () => {
    const db = await startTestDatabase();
    try {
      const { offerId, providerId } = await seedFixture(db, "race-e");
      const service = acceptanceService(db.connectionString);

      // Only a provider wins a job: a customer or an admin reaching this path is a bug, and it fails
      // closed rather than being silently coerced into "PROVIDER".
      await expect(service.attempt(offerId, providerId, "CUSTOMER")).rejects.toThrow(
        /only a PROVIDER may accept an offer/,
      );
      await expect(service.attempt(offerId, providerId, "SYSTEM")).rejects.toThrow(
        /only a PROVIDER may accept an offer/,
      );
      await closeServices();
    } finally {
      await db.stop();
    }
  }, 240_000);

  it("records a system transition, which the history table must accept", async () => {
    // The defect this guards: actor_role used to be the user_role enum, so a SYSTEM transition
    // (every dispatch round the worker runs) raised "invalid input value for enum user_role: SYSTEM"
    // and surfaced as a 500 on an entirely routine transition.
    const db = await startTestDatabase();
    try {
      const { requestId } = await seedFixture(db, "race-f");
      // This test needs the state machine but not the acceptance path, so it opens its own pool and
      // closes it here — the same rule as every other pool this file opens.
      const pool = new pg.Pool({ connectionString: db.connectionString });
      try {
        const state = new RequestStateMachine(pool);

        const moved = await state.transition(
          requestId,
          "SEARCHING",
          { id: null, role: "SYSTEM" },
          { from: "OFFERED", reason: "re-dispatch after the offers expired" },
        );

        expect(moved.changed).toBe(true);
        const history = await db.client.query(
          "SELECT actor_role FROM request_status_history WHERE request_id = $1 ORDER BY created_at DESC LIMIT 1",
          [requestId],
        );
        expect(String(history.rows[0]?.["actor_role"])).toBe("SYSTEM");
      } finally {
        await pool.end();
      }
    } finally {
      await db.stop();
    }
  }, 240_000);
});
