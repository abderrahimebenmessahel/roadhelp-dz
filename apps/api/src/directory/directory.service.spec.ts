/**
 * Unit tests for the directory service's RULES (the SQL is covered by the integration tests).
 *
 * What is proven here: the moderation state machine, the phone-number disclosure rule, the
 * duplicate-flagging decision, the object-level authorization decisions, and that every write is
 * audited. What is deliberately NOT proven here: that PostGIS actually computes a distance — that
 * belongs to `test/directory.integration.spec.ts`, against a real PostGIS container.
 */

import { describe, expect, it } from "vitest";
import { DomainError, fixedClock, type Clock } from "@roadhelp/shared";
import type { Kysely } from "kysely";
import type { Database } from "../db/database.js";
import {
  AuditAction,
  type AuditEntry,
  type AuditLogger,
  type Caller,
} from "../audit/audit-log.service.js";
import {
  DIRECTORY_TRANSITIONS,
  DUPLICATE_NAME_RADIUS_METERS,
  DUPLICATE_RADIUS_METERS,
  DirectoryService,
} from "./directory.service.js";
import { FakeDirectoryStore } from "./directory.store.fake.js";
import {
  parseCreateDirectoryEntry,
  parseRejectDirectoryEntry,
  parseReportDirectoryEntry,
  parseSearchDirectoryEntries,
} from "./directory.schemas.js";

const FIXED_NOW = new Date("2026-11-09T10:00:00.000Z");
const CLOCK: Clock = fixedClock(FIXED_NOW);

/** A recorder, so a test can assert the audit row without a database. */
class RecordingAuditLogger implements AuditLogger {
  readonly entries: AuditEntry[] = [];

  record(entry: AuditEntry): Promise<void> {
    this.entries.push(entry);
    return Promise.resolve();
  }
}

/**
 * A "database" whose transaction simply runs the callback.
 *
 * The service really does open a transaction for every write (that is what makes the write and its
 * audit row commit together), and this keeps that shape visible in the unit tests: the store is handed
 * the same executor the service was given, and no statement ever touches a socket. The integration
 * tests use the real thing.
 */
function fakeDatabase(): Kysely<Database> {
  const db = {
    transaction: () => ({
      execute: <T>(callback: (trx: Kysely<Database>) => Promise<T>): Promise<T> =>
        callback(db as unknown as Kysely<Database>),
    }),
  };
  return db as unknown as Kysely<Database>;
}

function createService(): {
  service: DirectoryService;
  store: FakeDirectoryStore;
  audit: RecordingAuditLogger;
} {
  const store = new FakeDirectoryStore();
  const audit = new RecordingAuditLogger();
  const service = new DirectoryService(fakeDatabase(), store, audit, CLOCK);
  return { service, store, audit };
}

const CUSTOMER: Caller = { userId: "user-customer", role: "CUSTOMER" };
const ADMIN: Caller = { userId: "user-admin", role: "ADMIN" };
const MODERATOR: Caller = { userId: "user-moderator", role: "MODERATOR" };

const ALGER = { lat: 36.7538, lng: 3.0588 };

function validCreate(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    type: "MECHANIC",
    name: "Garage Al Baraka",
    phone: "0555 12 34 56",
    location: ALGER,
    address: "12 rue de la Libération",
    wilaya: "16",
    ...overrides,
  };
}

describe("createEntry", () => {
  it("creates a PENDING entry with the phone normalised to E.164", async () => {
    const { service, store, audit } = createService();

    const created = await service.createEntry(parseCreateDirectoryEntry(validCreate()), CUSTOMER);

    expect(created.entry.status).toBe("PENDING");
    expect(created.entry.phoneE164).toBe("+213555123456");
    expect(created.duplicateOfIds).toEqual([]);
    const stored = store.entries[0];
    expect(stored?.addedBy).toBe(CUSTOMER.userId);
    expect(stored?.source).toBe("USER");
    expect(audit.entries.map((entry) => entry.action)).toEqual([AuditAction.directoryEntryCreated]);
  });

  it("flags a duplicate by normalised name and never merges it away", async () => {
    const { service, store } = createService();
    const first = await service.createEntry(parseCreateDirectoryEntry(validCreate()), CUSTOMER);

    // Same place, different spelling: "garage  al-baraka" is the same shop to a human and, after
    // normalisation, to the database function too.
    const second = await service.createEntry(
      parseCreateDirectoryEntry(
        validCreate({ name: "  garage  AL-BARAKA  ", phone: "0551 11 22 33" }),
      ),
      CUSTOMER,
    );

    expect(second.entry.status).toBe("DUPLICATE");
    expect(second.entry.duplicateOfId).toBe(first.entry.id);
    expect(second.duplicateOfIds).toContain(first.entry.id);
    // Two rows stay two rows: nothing was deleted, nothing was overwritten.
    expect(store.entries).toHaveLength(2);
    expect(store.entries[1]?.status).toBe("DUPLICATE");
  });

  it("flags a duplicate when the same type is within 60 m, even with a different name", async () => {
    const { service } = createService();
    await service.createEntry(parseCreateDirectoryEntry(validCreate()), CUSTOMER);

    const nearby = await service.createEntry(
      parseCreateDirectoryEntry(
        validCreate({
          name: "Unrelated Carburateur Plus",
          phone: "0551 11 22 33",
          location: { lat: ALGER.lat + 0.0002, lng: ALGER.lng },
        }),
      ),
      CUSTOMER,
    );

    expect(nearby.entry.status).toBe("DUPLICATE");
  });

  it("does not flag a same-named entry of a different type", async () => {
    const { service } = createService();
    await service.createEntry(parseCreateDirectoryEntry(validCreate()), CUSTOMER);

    const otherType = await service.createEntry(
      parseCreateDirectoryEntry(validCreate({ type: "FUEL_STATION", phone: "0551 11 22 33" })),
      CUSTOMER,
    );

    expect(otherType.entry.status).toBe("PENDING");
  });

  it("does not flag a same-type entry further than 60 m away", async () => {
    const { service } = createService();
    await service.createEntry(parseCreateDirectoryEntry(validCreate()), CUSTOMER);

    const faraway = await service.createEntry(
      parseCreateDirectoryEntry(
        validCreate({
          name: "Autre Garage Loin",
          phone: "0551 11 22 33",
          // ~2 km away: well past the 60 m duplicate radius.
          location: { lat: ALGER.lat + 0.02, lng: ALGER.lng },
        }),
      ),
      CUSTOMER,
    );

    expect(faraway.entry.status).toBe("PENDING");
  });

  it("does not flag a same-named entry 1000 km away: the name rule is scoped to a place", async () => {
    const { service, store } = createService();
    await service.createEntry(parseCreateDirectoryEntry(validCreate()), CUSTOMER);

    // Same name, same type, ~1000 km away (9 degrees of latitude): a different business that happens
    // to share a name. Flagging it would hand a moderator a comparison they cannot act on.
    const farAway = await service.createEntry(
      parseCreateDirectoryEntry(
        validCreate({
          name: "Garage Al Baraka",
          phone: "0551 99 88 77",
          location: { lat: ALGER.lat + 9, lng: ALGER.lng },
          wilaya: "11", // Tamanrasset
        }),
      ),
      CUSTOMER,
    );

    expect(farAway.entry.status).toBe("PENDING");
    expect(farAway.duplicateOfIds).toEqual([]);
    expect(store.entries).toHaveLength(2);
  });

  it("still flags a same-named entry within the name radius, which is what the rule is for", async () => {
    const { service } = createService();
    await service.createEntry(parseCreateDirectoryEntry(validCreate()), CUSTOMER);

    // ~4 km away (beyond the 60 m address rule, well inside the name radius).
    const nearby = await service.createEntry(
      parseCreateDirectoryEntry(
        validCreate({
          phone: "0551 99 88 77",
          location: { lat: ALGER.lat + 0.04, lng: ALGER.lng },
        }),
      ),
      CUSTOMER,
    );

    expect(nearby.entry.status).toBe("DUPLICATE");
  });

  it("has a 60 m address radius and a 25 km name radius, the documented duplicate rules", () => {
    expect(DUPLICATE_RADIUS_METERS).toBe(60);
    expect(DUPLICATE_NAME_RADIUS_METERS).toBe(25_000);
  });

  it("rejects a number that is not a valid Algerian phone number", async () => {
    const { service, store } = createService();

    await expect(
      service.createEntry(
        parseCreateDirectoryEntry(validCreate({ phone: "+33 6 12 34 56 78" })),
        CUSTOMER,
      ),
    ).rejects.toThrow(/not a valid Algerian phone number/);
    expect(store.entries).toHaveLength(0);
  });

  it("rejects a point outside WGS84", async () => {
    const { service } = createService();

    await expect(
      service.createEntry(
        parseCreateDirectoryEntry(validCreate({ location: { lat: 91, lng: 3 } })),
        CUSTOMER,
      ),
    ).rejects.toThrow(DomainError);
  });
});

describe("search", () => {
  async function seedApproved(
    service: DirectoryService,
    overrides: Record<string, unknown> = {},
  ): Promise<string> {
    const created = await service.createEntry(
      parseCreateDirectoryEntry(validCreate(overrides)),
      CUSTOMER,
    );
    await service.approve(created.entry.id, ADMIN);
    return created.entry.id;
  }

  it("returns only approved entries, with the phone masked for an anonymous caller", async () => {
    const { service } = createService();
    await service.createEntry(parseCreateDirectoryEntry(validCreate()), CUSTOMER); // PENDING
    const approvedId = await seedApproved(service, {
      name: "Garage Visible",
      phone: "0661 23 45 67",
    });

    const results = await service.search(parseSearchDirectoryEntries({}), null);

    expect(results).toHaveLength(1);
    expect(results[0]?.id).toBe(approvedId);
    // A masked number, never the real one.
    expect(results[0]?.phoneMasked).toBe("+213 66 … 67");
    expect(results[0]).not.toHaveProperty("phoneE164");
  });

  it("never returns a pending entry's phone, masked or otherwise", async () => {
    const { service } = createService();
    await service.createEntry(parseCreateDirectoryEntry(validCreate()), CUSTOMER);

    // A pending entry is not in the search result set at all, so its number cannot leak through it.
    const results = await service.search(parseSearchDirectoryEntries({ type: "MECHANIC" }), ADMIN);

    expect(results).toEqual([]);
  });

  it("returns the full number to an administrator and to the entry's author", async () => {
    const { service } = createService();
    await seedApproved(service, { phone: "0661 23 45 67" });

    const forAdmin = await service.search(parseSearchDirectoryEntries({}), ADMIN);
    expect(forAdmin[0]?.phoneE164).toBe("+213661234567");

    const forAuthor = await service.search(parseSearchDirectoryEntries({}), CUSTOMER);
    expect(forAuthor[0]?.phoneE164).toBe("+213661234567");
  });

  it("passes the spatial bounds through and orders by distance", async () => {
    const { service } = createService();
    const near = await seedApproved(service, { name: "Garage Proche", phone: "0661 23 45 67" });
    const far = await seedApproved(service, {
      name: "Garage Loin",
      phone: "0662 23 45 67",
      location: { lat: ALGER.lat + 0.2, lng: ALGER.lng }, // ~22 km
    });

    const results = await service.search(
      parseSearchDirectoryEntries({
        near: ALGER,
        radius: 5000,
        type: "MECHANIC",
        wilaya: "16",
        limit: 10,
      }),
      null,
    );

    expect(results.map((entry) => entry.id)).toEqual([near]);
    expect(results[0]?.distanceMeters).toBeLessThan(5000);
    // The far entry is outside the radius entirely.
    expect(results.map((entry) => entry.id)).not.toContain(far);
  });
});

describe("findById", () => {
  it("hides a pending entry from everyone but its author and an administrator", async () => {
    const { service } = createService();
    const created = await service.createEntry(parseCreateDirectoryEntry(validCreate()), CUSTOMER);

    await expect(service.findById(created.entry.id, null)).rejects.toThrow(/no directory entry/);
    const otherCustomer: Caller = { userId: "someone-else", role: "CUSTOMER" };
    await expect(service.findById(created.entry.id, otherCustomer)).rejects.toThrow(
      /no directory entry/,
    );

    // The author and the administrator see it (and the number).
    const asAuthor = await service.findById(created.entry.id, CUSTOMER);
    expect(asAuthor.phoneE164).toBe("+213555123456");
    const asAdmin = await service.findById(created.entry.id, ADMIN);
    expect(asAdmin.phoneE164).toBe("+213555123456");
  });

  it("reports a missing entry as not_found", async () => {
    const { service } = createService();
    await expect(service.findById("00000000-0000-0000-0000-000000000000", null)).rejects.toThrow(
      DomainError,
    );
  });
});

describe("reportEntry", () => {
  it("records a report and audits it", async () => {
    const { service, store, audit } = createService();
    const created = await service.createEntry(parseCreateDirectoryEntry(validCreate()), CUSTOMER);

    const report = await service.reportEntry(
      created.entry.id,
      parseReportDirectoryEntry({ reason: "WRONG_DATA", description: "Le numéro a changé" }),
      CUSTOMER,
    );

    expect(report.status).toBe("OPEN");
    expect(report.reason).toBe("WRONG_DATA");
    expect(store.reports).toHaveLength(1);
    expect(audit.entries.at(-1)?.action).toBe(AuditAction.directoryEntryReported);
  });

  it("allows a reporter to report their own entry", async () => {
    const { service, store } = createService();
    const created = await service.createEntry(parseCreateDirectoryEntry(validCreate()), CUSTOMER);

    await service.reportEntry(
      created.entry.id,
      parseReportDirectoryEntry({ reason: "CLOSED" }),
      CUSTOMER,
    );

    expect(store.reports).toHaveLength(1);
  });

  it("rejects a report on an entry that does not exist", async () => {
    const { service } = createService();
    await expect(
      service.reportEntry(
        "00000000-0000-0000-0000-000000000000",
        parseReportDirectoryEntry({ reason: "OTHER", description: "nope" }),
        CUSTOMER,
      ),
    ).rejects.toThrow(/no directory entry/);
  });
});

describe("moderation", () => {
  it("lists the pending queue for an administrator only", async () => {
    const { service } = createService();
    await service.createEntry(parseCreateDirectoryEntry(validCreate()), CUSTOMER);

    await expect(service.listPendingForModeration(CUSTOMER, 10)).rejects.toThrow(
      /limited to staff accounts/,
    );
    const queue = await service.listPendingForModeration(ADMIN, 10);
    expect(queue).toHaveLength(1);
    // The moderation queue is where an administrator needs the real number to verify against.
    expect(queue[0]?.phoneE164).toBe("+213555123456");
  });

  it("approves, making the entry searchable, and audits the decision", async () => {
    const { service, audit } = createService();
    const created = await service.createEntry(parseCreateDirectoryEntry(validCreate()), CUSTOMER);

    const approved = await service.approve(created.entry.id, ADMIN);

    expect(approved.status).toBe("APPROVED");
    expect(approved.verifiedBy).toBe(ADMIN.userId);
    const decision = audit.entries.at(-1);
    expect(decision?.action).toBe(AuditAction.directoryEntryApproved);
    expect(decision?.actorId).toBe(ADMIN.userId);
    expect(decision?.before).toEqual({ status: "PENDING", duplicateOfId: null });
  });

  it("refuses a second, identical decision as an illegal transition, not a silent overwrite", async () => {
    const { service } = createService();
    const created = await service.createEntry(parseCreateDirectoryEntry(validCreate()), CUSTOMER);
    await service.approve(created.entry.id, ADMIN);

    // APPROVED → APPROVED is not a legal transition, so a double-clicked approval cannot be applied
    // twice; the entry keeps the first decision's reviewer and instant.
    await expect(service.approve(created.entry.id, ADMIN)).rejects.toThrow(
      /cannot become APPROVED/,
    );
  });

  it("lets a moderator withdraw an approval they made by mistake", async () => {
    const { service } = createService();
    const created = await service.createEntry(parseCreateDirectoryEntry(validCreate()), CUSTOMER);
    await service.approve(created.entry.id, ADMIN);

    const withdrawn = await service.reject(created.entry.id, "approved in error", ADMIN);

    expect(withdrawn.status).toBe("REJECTED");
  });

  it("treats a rejection as final: the author re-submits instead of editing", async () => {
    const { service } = createService();
    const created = await service.createEntry(parseCreateDirectoryEntry(validCreate()), CUSTOMER);
    await service.reject(created.entry.id, "wrong data", ADMIN);

    const error = await service.approve(created.entry.id, ADMIN).catch((cause: unknown) => cause);
    expect(error).toBeInstanceOf(DomainError);
    expect((error as DomainError).code).toBe("invalid_state_transition");
  });

  it("has only legal transitions in DIRECTORY_TRANSITIONS", () => {
    // No status may be re-decided into itself, EXCEPT a duplicate being re-pointed at a different
    // canonical row: that is a moderator correcting WHICH row is the original, not a second decision.
    for (const [from, targets] of Object.entries(DIRECTORY_TRANSITIONS)) {
      if (from !== "DUPLICATE") {
        expect(targets, `${from} must not transition to itself`).not.toContain(from);
      }
    }
    expect(DIRECTORY_TRANSITIONS.PENDING).toEqual(["APPROVED", "REJECTED", "DUPLICATE"]);
    // An auto-flagged duplicate is still the moderator's to decide.
    expect(DIRECTORY_TRANSITIONS.DUPLICATE).toContain("APPROVED");
    // A rejected entry is final; the author submits a new entry instead of editing this one.
    expect(DIRECTORY_TRANSITIONS.REJECTED).toEqual([]);
  });

  it("refuses moderation by anyone who is not an administrator, including the author", async () => {
    const { service } = createService();
    const created = await service.createEntry(parseCreateDirectoryEntry(validCreate()), CUSTOMER);

    // A customer cannot approve their own entry: self-approval would be an elevation of privilege.
    await expect(service.approve(created.entry.id, CUSTOMER)).rejects.toThrow(
      /forbidden|limited to staff accounts/,
    );
    await expect(service.listPendingForModeration(CUSTOMER, 10)).rejects.toThrow(
      /limited to staff accounts/,
    );
  });

  it("lets a moderator moderate, while the phone stays masked for them", async () => {
    const { service, audit } = createService();
    const created = await service.createEntry(parseCreateDirectoryEntry(validCreate()), CUSTOMER);

    const queue = await service.listPendingForModeration(MODERATOR, 10);
    expect(queue).toHaveLength(1);
    // RBAC with a privacy edge: a moderator may decide the entry without seeing the full number.
    expect(queue[0]?.phoneE164).not.toBe("+213555123456");

    const approved = await service.approve(created.entry.id, MODERATOR);
    expect(approved.status).toBe("APPROVED");
    expect(audit.entries.at(-1)?.actorRole).toBe("MODERATOR");
  });

  it("uses 403 (forbidden), not 404, for a non-administrator on an entry that exists", async () => {
    const { service } = createService();
    const created = await service.createEntry(parseCreateDirectoryEntry(validCreate()), CUSTOMER);

    // The distinction is the point of the rule: the resource exists and this caller may not change it.
    const error = await service
      .approve(created.entry.id, CUSTOMER)
      .catch((cause: unknown) => cause);
    expect(error).toBeInstanceOf(DomainError);
    expect((error as DomainError).code).toBe("forbidden");
  });

  it("returns 404 for a decision on an entry that does not exist", async () => {
    const { service } = createService();
    const error = await service
      .approve("00000000-0000-0000-0000-000000000000", ADMIN)
      .catch((cause: unknown) => cause);
    expect((error as DomainError).code).toBe("not_found");
  });

  it("rejects with the reason recorded in the audit row", async () => {
    const { service, audit } = createService();
    const created = await service.createEntry(parseCreateDirectoryEntry(validCreate()), CUSTOMER);

    const rejected = await service.reject(
      created.entry.id,
      parseRejectDirectoryEntry({ reason: "Ce numéro ne répond plus" }).reason,
      ADMIN,
    );

    expect(rejected.status).toBe("REJECTED");
    expect(audit.entries.at(-1)?.after).toMatchObject({
      status: "REJECTED",
      reason: "Ce numéro ne répond plus",
    });
  });

  it("marks a duplicate against a named row, and the moderator can still approve it", async () => {
    const { service, store } = createService();
    const canonical = await service.createEntry(parseCreateDirectoryEntry(validCreate()), CUSTOMER);
    const duplicate = await service.createEntry(
      parseCreateDirectoryEntry(validCreate({ phone: "0551 11 22 33" })),
      CUSTOMER,
    );
    expect(duplicate.entry.status).toBe("DUPLICATE");

    const marked = await service.markDuplicate(duplicate.entry.id, canonical.entry.id, ADMIN);
    expect(marked.status).toBe("DUPLICATE");
    expect(marked.duplicateOfId).toBe(canonical.entry.id);
    expect(store.entries).toHaveLength(2);

    // Approving the duplicate instead: the row survives, and it stops being a duplicate.
    const approved = await service.approve(duplicate.entry.id, ADMIN);
    expect(approved.status).toBe("APPROVED");
    expect(approved.duplicateOfId).toBeNull();
  });

  it("refuses to mark an entry as a duplicate of itself", async () => {
    const { service } = createService();
    const created = await service.createEntry(parseCreateDirectoryEntry(validCreate()), CUSTOMER);

    await expect(service.markDuplicate(created.entry.id, created.entry.id, ADMIN)).rejects.toThrow(
      /cannot be a duplicate of itself/,
    );
  });

  it("refuses to mark a duplicate against a row that does not exist", async () => {
    const { service } = createService();
    const created = await service.createEntry(parseCreateDirectoryEntry(validCreate()), CUSTOMER);

    await expect(
      service.markDuplicate(created.entry.id, "00000000-0000-0000-0000-000000000000", ADMIN),
    ).rejects.toThrow(/no directory entry/);
  });

  it("uses the injected clock, so the moderation instant is the one recorded", async () => {
    const { service, store } = createService();
    const created = await service.createEntry(parseCreateDirectoryEntry(validCreate()), CUSTOMER);

    await service.approve(created.entry.id, ADMIN);

    expect(store.entries[0]?.verifiedAt).toEqual(FIXED_NOW);
  });

  it("runs the write and its audit row on the same executor (the transaction handle)", async () => {
    const { service, store, audit } = createService();
    const created = await service.createEntry(parseCreateDirectoryEntry(validCreate()), CUSTOMER);

    await service.approve(created.entry.id, ADMIN);

    // The fake ignores the executor argument, so this asserts the shape of the call, not the DB: the
    // audit entry names the row that changed and who changed it.
    expect(audit.entries.map((entry) => entry.entityId)).toEqual([
      created.entry.id,
      created.entry.id,
    ]);
    expect(store.statusUpdates[0]?.update.verifiedAt).toEqual(FIXED_NOW);
  });
});
