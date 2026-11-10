/**
 * The directory, against a real PostgreSQL + PostGIS container (docs/TEST-STRATEGY.md).
 *
 * What this proves that the unit tests cannot: that the spatial queries are real (`ST_DWithin`,
 * `ST_Distance`, the GiST index, the database-side name normalisation), that the CHECK constraints
 * hold, that the conditional moderation UPDATE refuses a second decision, and that the HTTP status
 * codes are what the constitution promises — a 403 for object-level authorization, a 404 for an
 * invisible entry, a 200 whose body contains no phone number.
 *
 * Every `it` gets its own database, so a leftover row cannot flake the next test.
 */

import { describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { DirectoryModule } from "../src/directory/directory.module.js";
import { startTestDatabase, type TestDatabase } from "./postgis-container.js";
import { bodyOf, createApiTestApp, databaseFor } from "./nest-test-app.js";

/** Algiers city centre: the launcher wilaya, and a real point on the map. */
const ALGER = { lat: 36.7538, lng: 3.0588 };
const NEARBY = { lat: 36.7539, lng: 3.0588 }; // ~11 m away
const FAR_AWAY = { lat: 36.79, lng: 3.06 }; // ~4 km away

async function seedUser(
  db: TestDatabase,
  role: "CUSTOMER" | "ADMIN",
  label: string,
): Promise<string> {
  const id = randomUUID();
  await db.client.query(
    `INSERT INTO users (id, phone_e164, role, status, display_name, locale, consent_given_at, consent_version)
     VALUES ($1, $2, $3, 'ACTIVE', $4, 'ar', now(), 'integration')`,
    [id, `+213555${String(Math.floor(Math.random() * 1_000_000)).padStart(6, "0")}`, role, label],
  );
  return id;
}

const VALID_BODY = {
  type: "MECHANIC",
  name: "Garage Al Baraka",
  phone: "0555 12 34 56",
  location: ALGER,
  address: "12 rue de la Libération, Alger",
  wilaya: "16",
};

describe("the community directory against real PostGIS", () => {
  it("flags a duplicate by normalised name and never merges the two rows", async () => {
    const db = await startTestDatabase();
    try {
      const test = await createApiTestApp({
        moduleClass: DirectoryModule,
        database: databaseFor(db.connectionString),
      });
      const author = await seedUser(db, "CUSTOMER", "auteur");
      const created = await test
        .post("/v1/directory/entries")
        .set({ "x-test-user": author, "x-test-role": "CUSTOMER" })
        .send(VALID_BODY)
        .expect(201);

      // Same shop, different spelling: the database normalisation makes it a duplicate.
      const duplicate = await test
        .post("/v1/directory/entries")
        .set({ "x-test-user": author, "x-test-role": "CUSTOMER" })
        .send({ ...VALID_BODY, name: "  garage  AL-BARAKA  ", phone: "0551 11 22 33" })
        .expect(201);

      expect(bodyOf<{ entry: { status: string } }>(duplicate).entry.status).toBe("DUPLICATE");
      expect(duplicate.body.duplicateOfIds).toEqual([
        bodyOf<{ entry: { id: string } }>(created).entry.id,
      ]);

      // Two rows stay two rows: the newcomer is flagged, not merged and not deleted.
      const rows = await db.client.query(
        "SELECT id, status, duplicate_of_id FROM directory_entries ORDER BY created_at",
      );
      expect(rows.rowCount).toBe(2);
      expect(String(rows.rows[1]?.["duplicate_of_id"])).toBe(
        String(bodyOf<{ entry: { id: string } }>(created).entry.id),
      );
      await test.app.close();
    } finally {
      await db.stop();
    }
  }, 240_000);

  it("flags a same-type entry within 60 m, but not one further away or of another type", async () => {
    const db = await startTestDatabase();
    try {
      const test = await createApiTestApp({
        moduleClass: DirectoryModule,
        database: databaseFor(db.connectionString),
      });
      const author = await seedUser(db, "CUSTOMER", "auteur");
      const original = await test
        .post("/v1/directory/entries")
        .set({ "x-test-user": author, "x-test-role": "CUSTOMER" })
        .send(VALID_BODY)
        .expect(201);

      // ~11 m away, same type, deliberately dissimilar name.
      const near = await test
        .post("/v1/directory/entries")
        .set({ "x-test-user": author, "x-test-role": "CUSTOMER" })
        .send({
          ...VALID_BODY,
          name: "Carburateurs Plus",
          phone: "0551 11 22 33",
          location: NEARBY,
        })
        .expect(201);
      expect(bodyOf<{ entry: { status: string } }>(near).entry.status).toBe("DUPLICATE");

      // ~4 km away AND a different name: not a duplicate on either rule.
      const far = await test
        .post("/v1/directory/entries")
        .set({ "x-test-user": author, "x-test-role": "CUSTOMER" })
        .send({
          ...VALID_BODY,
          name: "Garage Du Centre",
          phone: "0551 44 55 66",
          location: FAR_AWAY,
        })
        .expect(201);
      expect(bodyOf<{ entry: { status: string } }>(far).entry.status).toBe("PENDING");

      // Same place and name, but a fuel station: a different kind of place, not a duplicate.
      const otherType = await test
        .post("/v1/directory/entries")
        .set({ "x-test-user": author, "x-test-role": "CUSTOMER" })
        .send({ ...VALID_BODY, type: "FUEL_STATION", phone: "0551 77 88 99" })
        .expect(201);
      expect(bodyOf<{ entry: { status: string } }>(otherType).entry.status).toBe("PENDING");

      // And the normalisation runs in the database: the GIST index and the expression index both
      // exist, which is what keeps these queries from being a table scan.
      const indexes = await db.client.query(
        "SELECT indexname FROM pg_indexes WHERE tablename = 'directory_entries'",
      );
      const names = indexes.rows.map((row) => String(row["indexname"]));
      expect(names).toContain("directory_entries_location_gist");
      expect(names).toContain("directory_entries_name_normalised");
      expect(bodyOf<{ entry: { id: string } }>(original).entry.id).toBeDefined();
      await test.app.close();
    } finally {
      await db.stop();
    }
  }, 240_000);

  it("does not flag a same-named entry 1000 km away, because the name rule is scoped to a place", async () => {
    const db = await startTestDatabase();
    try {
      const test = await createApiTestApp({
        moduleClass: DirectoryModule,
        database: databaseFor(db.connectionString),
      });
      const author = await seedUser(db, "CUSTOMER", "auteur");
      await test
        .post("/v1/directory/entries")
        .set({ "x-test-user": author, "x-test-role": "CUSTOMER" })
        .send(VALID_BODY)
        .expect(201);

      // Same name, same type, ~1000 km away (9 degrees of latitude ≈ 1000 km): a DIFFERENT business
      // that happens to share a name. Flagging it would hand a moderator a comparison they cannot act
      // on, and the two entries are in different wilayas.
      const farAway = await test
        .post("/v1/directory/entries")
        .set({ "x-test-user": author, "x-test-role": "CUSTOMER" })
        .send({
          ...VALID_BODY,
          name: "Garage Al Baraka",
          phone: "0551 99 88 77",
          location: { lat: ALGER.lat + 9, lng: ALGER.lng },
          wilaya: "11",
        })
        .expect(201);

      expect(bodyOf<{ entry: { status: string } }>(farAway).entry.status).toBe("PENDING");
      await test.app.close();
    } finally {
      await db.stop();
    }
  }, 240_000);

  it("never returns a pending entry's phone to a non-owner, and hides the entry entirely", async () => {
    const db = await startTestDatabase();
    try {
      const test = await createApiTestApp({
        moduleClass: DirectoryModule,
        database: databaseFor(db.connectionString),
      });
      const author = await seedUser(db, "CUSTOMER", "auteur");
      const stranger = await seedUser(db, "CUSTOMER", "inconnu");

      const created = await test
        .post("/v1/directory/entries")
        .set({ "x-test-user": author, "x-test-role": "CUSTOMER" })
        .send(VALID_BODY)
        .expect(201);

      // The author reads their own entry and their own number.
      const asAuthor = await test
        .get(`/v1/directory/entries/${bodyOf<{ entry: { id: string } }>(created).entry.id}`)
        .set({ "x-test-user": author, "x-test-role": "CUSTOMER" })
        .expect(200);
      expect(bodyOf<{ phoneE164: string }>(asAuthor).phoneE164).toBe("+213555123456");

      // A stranger is told the entry does not exist: an unapproved submission is not public
      // knowledge, so `not_found` is the honest answer and `forbidden` would be a lie.
      await test
        .get(`/v1/directory/entries/${bodyOf<{ entry: { id: string } }>(created).entry.id}`)
        .set({ "x-test-user": stranger, "x-test-role": "CUSTOMER" })
        .expect(404)
        .expect((response) => {
          const body = JSON.stringify(response.body);
          expect(body).not.toContain("555");
          expect(body).not.toContain("Garage Al Baraka");
        });

      // Search never sees it either, so its number cannot leak through the list.
      const search = await test.get("/v1/directory/entries").expect(200);
      expect(bodyOf<{ items: unknown[] }>(search).items).toEqual([]);
      await test.app.close();
    } finally {
      await db.stop();
    }
  }, 240_000);

  it("searches only approved entries, masks the phone, and orders by real distance", async () => {
    const db = await startTestDatabase();
    try {
      const test = await createApiTestApp({
        moduleClass: DirectoryModule,
        database: databaseFor(db.connectionString),
      });
      const author = await seedUser(db, "CUSTOMER", "auteur");
      const admin = await seedUser(db, "ADMIN", "administrateur");

      const near = await test
        .post("/v1/directory/entries")
        .set({ "x-test-user": author, "x-test-role": "CUSTOMER" })
        .send({ ...VALID_BODY, name: "Garage Proche", phone: "0661 23 45 67", location: NEARBY })
        .expect(201);
      const far = await test
        .post("/v1/directory/entries")
        .set({ "x-test-user": author, "x-test-role": "CUSTOMER" })
        .send({ ...VALID_BODY, name: "Garage Loin", phone: "0662 23 45 67", location: FAR_AWAY })
        .expect(201);
      const pending = await test
        .post("/v1/directory/entries")
        .set({ "x-test-user": author, "x-test-role": "CUSTOMER" })
        .send({ ...VALID_BODY, name: "Garage En Attente", phone: "0663 23 45 67" })
        .expect(201);

      await test
        .post(
          `/v1/admin/directory/entries/${bodyOf<{ entry: { id: string } }>(near).entry.id}/approve`,
        )
        .set({ "x-test-user": admin, "x-test-role": "ADMIN" })
        .expect(200);
      await test
        .post(
          `/v1/admin/directory/entries/${bodyOf<{ entry: { id: string } }>(far).entry.id}/approve`,
        )
        .set({ "x-test-user": admin, "x-test-role": "ADMIN" })
        .expect(200);

      // Anonymous search: approved only, masked numbers, ordered by the PostGIS distance.
      const search = await test
        .get("/v1/directory/entries")
        .query({ "near[lat]": ALGER.lat, "near[lng]": ALGER.lng, radius: 20000, limit: 10 })
        .expect(200);
      const items = bodyOf<{
        items: { id: string; phoneMasked?: string; distanceMeters?: number }[];
      }>(search).items;
      const ids = items.map((item) => item.id);
      expect(ids).toEqual([
        bodyOf<{ entry: { id: string } }>(near).entry.id,
        bodyOf<{ entry: { id: string } }>(far).entry.id,
      ]);
      expect(items[0]?.phoneMasked).toBe("+213 661 … 4567");
      expect(items[0]).not.toHaveProperty("phoneE164");
      expect(items[0]?.distanceMeters).toBeLessThan(items[1]?.distanceMeters ?? 0);
      // The pending entry is nowhere in the result.
      expect(ids).not.toContain(bodyOf<{ entry: { id: string } }>(pending).entry.id);

      // An administrator gets the real number, because the moderation queue is where it is needed.
      const asAdmin = await test
        .get("/v1/directory/entries")
        .query({ "near[lat]": ALGER.lat, "near[lng]": ALGER.lng, radius: 20000 })
        .set({ "x-test-user": admin, "x-test-role": "ADMIN" })
        .expect(200);
      expect(bodyOf<{ items: { phoneE164: string }[] }>(asAdmin).items[0]?.phoneE164).toBe(
        "+213661234567",
      );
      await test.app.close();
    } finally {
      await db.stop();
    }
  }, 240_000);

  it("audits an administrator's approval with the before and after states", async () => {
    const db = await startTestDatabase();
    try {
      const test = await createApiTestApp({
        moduleClass: DirectoryModule,
        database: databaseFor(db.connectionString),
      });
      const author = await seedUser(db, "CUSTOMER", "auteur");
      const admin = await seedUser(db, "ADMIN", "administrateur");

      const created = await test
        .post("/v1/directory/entries")
        .set({ "x-test-user": author, "x-test-role": "CUSTOMER" })
        .send(VALID_BODY)
        .expect(201);

      await test
        .post(
          `/v1/admin/directory/entries/${bodyOf<{ entry: { id: string } }>(created).entry.id}/approve`,
        )
        .set({ "x-test-user": admin, "x-test-role": "ADMIN" })
        .expect(200);

      const audit = await db.client.query(
        `SELECT action, actor_id, entity_type, entity_id, before, after
         FROM audit_log WHERE entity_id = $1 ORDER BY created_at`,
        [bodyOf<{ entry: { id: string } }>(created).entry.id],
      );
      expect(audit.rows.map((row) => String(row["action"]))).toEqual([
        "directory_entry.created",
        "directory_entry.approved",
      ]);
      const approval = audit.rows[1];
      expect(String(approval?.["actor_id"])).toBe(admin);
      expect(approval?.["before"]).toMatchObject({ status: "PENDING" });
      expect(approval?.["after"]).toMatchObject({ status: "APPROVED" });
      await test.app.close();
    } finally {
      await db.stop();
    }
  }, 240_000);

  it("records the ip and the user agent on every audit row, so a decision can be traced to a place", async () => {
    const db = await startTestDatabase();
    try {
      const test = await createApiTestApp({
        moduleClass: DirectoryModule,
        database: databaseFor(db.connectionString),
      });
      const author = await seedUser(db, "CUSTOMER", "auteur");
      const admin = await seedUser(db, "ADMIN", "administrateur");

      const created = await test
        .post("/v1/directory/entries")
        .set({ "x-test-user": author, "x-test-role": "CUSTOMER" })
        .send(VALID_BODY)
        .expect(201);
      await test
        .post(`/v1/admin/directory/entries/${created.body.entry.id}/approve`)
        .set({ "x-test-user": admin, "x-test-role": "ADMIN" })
        .expect(200);

      const audit = await db.client.query(
        `SELECT action, actor_id, ip, user_agent FROM audit_log ORDER BY created_at`,
      );
      expect(audit.rows).toHaveLength(2);
      // Neither column may be NULL: WHO acted is the identity, FROM WHERE is only available at the
      // moment of the request (a reviewer found them NULL for every row in the first pass).
      for (const row of audit.rows) {
        expect(row["ip"], `ip on ${String(row["action"])}`).not.toBeNull();
        expect(String(row["ip"]).length).toBeGreaterThan(0);
        expect(row["user_agent"], `user_agent on ${String(row["action"])}`).not.toBeNull();
        expect(String(row["user_agent"])).toBe("roadhelp-integration-test");
      }
      await test.app.close();
    } finally {
      await db.stop();
    }
  }, 240_000);

  it("returns 404 — not 500 — for a path parameter that is not a UUID", async () => {
    const db = await startTestDatabase();
    try {
      const test = await createApiTestApp({
        moduleClass: DirectoryModule,
        database: databaseFor(db.connectionString),
      });
      const author = await seedUser(db, "CUSTOMER", "auteur");
      const admin = await seedUser(db, "ADMIN", "administrateur");
      const created = await test
        .post("/v1/directory/entries")
        .set({ "x-test-user": author, "x-test-role": "CUSTOMER" })
        .send(VALID_BODY)
        .expect(201);

      // Postgres answers `invalid input syntax for type uuid` to this; the boundary answers 404
      // before the database is ever asked, which is both honest and non-leaking.
      await test
        .get("/v1/directory/entries/not-a-uuid")
        .expect(404)
        .expect((response) => {
          expect(bodyOf<{ code: string }>(response).code).toBe("not_found");
        });
      await test
        .post("/v1/directory/entries/not-a-uuid/reports")
        .set({ "x-test-user": author, "x-test-role": "CUSTOMER" })
        .send({ reason: "CLOSED" })
        .expect(404);
      await test
        .post("/v1/admin/directory/entries/not-a-uuid/approve")
        .set({ "x-test-user": admin, "x-test-role": "ADMIN" })
        .expect(404);

      // The real id still works, so the check is not swallowing everything.
      await test
        .get(`/v1/directory/entries/${created.body.entry.id}`)
        .set({ "x-test-user": author, "x-test-role": "CUSTOMER" })
        .expect(200);
      await test.app.close();
    } finally {
      await db.stop();
    }
  }, 240_000);

  it("returns 403 — not 404 — when a non-administrator tries to mutate somebody else's entry", async () => {
    const db = await startTestDatabase();
    try {
      const test = await createApiTestApp({
        moduleClass: DirectoryModule,
        database: databaseFor(db.connectionString),
      });
      const author = await seedUser(db, "CUSTOMER", "auteur");
      const otherCustomer = await seedUser(db, "CUSTOMER", "autre");
      const admin = await seedUser(db, "ADMIN", "administrateur");

      const created = await test
        .post("/v1/directory/entries")
        .set({ "x-test-user": author, "x-test-role": "CUSTOMER" })
        .send(VALID_BODY)
        .expect(201);

      // The author cannot approve their own entry either: self-approval would be an elevation of
      // privilege, so the answer is 403 for everyone who is not an administrator.
      for (const caller of [author, otherCustomer]) {
        const response = await test
          .post(
            `/v1/admin/directory/entries/${bodyOf<{ entry: { id: string } }>(created).entry.id}/approve`,
          )
          .set({ "x-test-user": caller, "x-test-role": "CUSTOMER" })
          .expect(403);
        expect(bodyOf<{ code: string }>(response).code).toBe("forbidden");
      }

      // The entry is untouched, and the ADMIN controller is really mounted: its queue route answers
      // an administrator with 200 and a customer with 403.
      const queue = await test
        .get("/v1/admin/directory/entries")
        .set({ "x-test-user": admin, "x-test-role": "ADMIN" })
        .expect(200);
      expect(bodyOf<{ items: { id: string }[] }>(queue).items.map((item) => item.id)).toEqual([
        bodyOf<{ entry: { id: string } }>(created).entry.id,
      ]);
      await test.app.close();
    } finally {
      await db.stop();
    }
  }, 240_000);

  it("refuses a second decision with 409 rather than overwriting the first", async () => {
    const db = await startTestDatabase();
    try {
      const test = await createApiTestApp({
        moduleClass: DirectoryModule,
        database: databaseFor(db.connectionString),
      });
      const author = await seedUser(db, "CUSTOMER", "auteur");
      const admin = await seedUser(db, "ADMIN", "administrateur");

      const created = await test
        .post("/v1/directory/entries")
        .set({ "x-test-user": author, "x-test-role": "CUSTOMER" })
        .send(VALID_BODY)
        .expect(201);

      await test
        .post(
          `/v1/admin/directory/entries/${bodyOf<{ entry: { id: string } }>(created).entry.id}/approve`,
        )
        .set({ "x-test-user": admin, "x-test-role": "ADMIN" })
        .expect(200);
      const second = await test
        .post(
          `/v1/admin/directory/entries/${bodyOf<{ entry: { id: string } }>(created).entry.id}/approve`,
        )
        .set({ "x-test-user": admin, "x-test-role": "ADMIN" })
        .expect(409);
      expect(bodyOf<{ code: string }>(second).code).toBe("invalid_state_transition");

      // A row-level check, not a client claim: exactly one APPROVED row exists.
      const rows = await db.client.query(
        "SELECT status, verified_by FROM directory_entries WHERE id = $1",
        [bodyOf<{ entry: { id: string } }>(created).entry.id],
      );
      expect(rows.rows[0]?.["status"]).toBe("APPROVED");
      expect(String(rows.rows[0]?.["verified_by"])).toBe(admin);
      await test.app.close();
    } finally {
      await db.stop();
    }
  }, 240_000);

  it("enforces the wilaya constraint the migration declares", async () => {
    const db = await startTestDatabase();
    try {
      const test = await createApiTestApp({
        moduleClass: DirectoryModule,
        database: databaseFor(db.connectionString),
      });
      const author = await seedUser(db, "CUSTOMER", "auteur");

      // The boundary rejects it first, so a client gets a 400 and not a constraint violation.
      await test
        .post("/v1/directory/entries")
        .set({ "x-test-user": author, "x-test-role": "CUSTOMER" })
        .send({ ...VALID_BODY, wilaya: "99" })
        .expect(400);

      // And the database agrees: writing past the boundary is refused too.
      await expect(
        db.client.query(
          `INSERT INTO directory_entries (type, name, phone_e164, location, wilaya)
           VALUES ('MECHANIC', 'X', '+213555000001', ST_SetSRID(ST_MakePoint(3.05, 36.75), 4326), '99')`,
        ),
      ).rejects.toThrow(/wilaya/);

      // A phone number that is not E.164 is refused by the same CHECK.
      await expect(
        db.client.query(
          `INSERT INTO directory_entries (type, name, phone_e164, location, wilaya)
           VALUES ('MECHANIC', 'X', '0555000001', ST_SetSRID(ST_MakePoint(3.05, 36.75), 4326), '16')`,
        ),
      ).rejects.toThrow(/phone_is_e164/);
      await test.app.close();
    } finally {
      await db.stop();
    }
  }, 240_000);

  it("records a report, including one a user files against their own entry", async () => {
    const db = await startTestDatabase();
    try {
      const test = await createApiTestApp({
        moduleClass: DirectoryModule,
        database: databaseFor(db.connectionString),
      });
      const author = await seedUser(db, "CUSTOMER", "auteur");

      const created = await test
        .post("/v1/directory/entries")
        .set({ "x-test-user": author, "x-test-role": "CUSTOMER" })
        .send(VALID_BODY)
        .expect(201);

      const report = await test
        .post(
          `/v1/directory/entries/${bodyOf<{ entry: { id: string } }>(created).entry.id}/reports`,
        )
        .set({ "x-test-user": author, "x-test-role": "CUSTOMER" })
        .send({ reason: "CLOSED", description: "Fermé depuis hier" })
        .expect(201);

      expect(bodyOf<{ status: string }>(report).status).toBe("OPEN");
      const rows = await db.client.query(
        "SELECT reason, reporter_id FROM directory_reports WHERE entry_id = $1",
        [bodyOf<{ entry: { id: string } }>(created).entry.id],
      );
      expect(rows.rows[0]?.["reason"]).toBe("CLOSED");
      expect(String(rows.rows[0]?.["reporter_id"])).toBe(author);
      await test.app.close();
    } finally {
      await db.stop();
    }
  }, 240_000);

  it("rejects a phone number the shared normaliser cannot prove", async () => {
    const db = await startTestDatabase();
    try {
      const test = await createApiTestApp({
        moduleClass: DirectoryModule,
        database: databaseFor(db.connectionString),
      });
      const author = await seedUser(db, "CUSTOMER", "auteur");

      await test
        .post("/v1/directory/entries")
        .set({ "x-test-user": author, "x-test-role": "CUSTOMER" })
        .send({ ...VALID_BODY, phone: "+33 6 12 34 56 78" })
        .expect(400)
        .expect((response) => {
          expect(response.body.code).toBe("invalid_input");
          expect(bodyOf<{ detail: string }>(response).detail).toMatch(
            /not a valid Algerian phone number/,
          );
        });

      const count = await db.client.query("SELECT count(*)::int AS n FROM directory_entries");
      expect(count.rows[0]?.["n"]).toBe(0);
      await test.app.close();
    } finally {
      await db.stop();
    }
  }, 240_000);
});
