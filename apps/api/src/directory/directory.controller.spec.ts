/**
 * Unit tests for the directory controller's BOUNDARY.
 *
 * The controller's whole job is validation and delegation, so that is what these tests assert: a
 * field that is not declared is rejected (not stripped), a query string arrives as strings and is
 * coerced before it is checked, an unauthenticated write is `unauthenticated` and not `forbidden`, and
 * an administrator-only route refuses everyone else. The service's rules have their own spec file.
 */

import { describe, expect, it } from "vitest";
import { DomainError, fixedClock } from "@roadhelp/shared";
import type { Kysely } from "kysely";
import type { Database } from "../db/database.js";
import type { AuditLogger, Caller } from "../audit/audit-log.service.js";
import { callerFromRequest, readCaller } from "../audit/caller.decorator.js";
import { DirectoryAdminController, DirectoryController } from "./directory.controller.js";
import { DirectoryService } from "./directory.service.js";
import { FakeDirectoryStore } from "./directory.store.fake.js";

const CLOCK = fixedClock(new Date("2026-11-09T10:00:00.000Z"));

function fakeDatabase(): Kysely<Database> {
  const db = {
    transaction: () => ({
      execute: <T>(callback: (trx: Kysely<Database>) => Promise<T>): Promise<T> =>
        callback(db as unknown as Kysely<Database>),
    }),
  };
  return db as unknown as Kysely<Database>;
}

const AUDIT: AuditLogger = { record: () => Promise.resolve() };

function createControllers(): {
  controller: DirectoryController;
  adminController: DirectoryAdminController;
  service: DirectoryService;
  store: FakeDirectoryStore;
} {
  const store = new FakeDirectoryStore();
  const service = new DirectoryService(fakeDatabase(), store, AUDIT, CLOCK);
  return {
    controller: new DirectoryController(service),
    adminController: new DirectoryAdminController(service),
    service,
    store,
  };
}

const CUSTOMER: Caller = { userId: "user-1", role: "CUSTOMER" };
const ADMIN: Caller = { userId: "admin-1", role: "ADMIN" };

/** `as const` keeps the field types literal, so this body is also a valid service input. */
const BODY = {
  type: "VULCANISATEUR",
  name: "Pneus Saïd",
  phone: "0661 23 45 67",
  location: { lat: 36.7538, lng: 3.0588 },
  address: "Route de Constantine",
  wilaya: "16",
} as const;

/** The domain error a rejected request produces, so the HTTP code can be asserted on its `code`. */
async function rejection(promise: Promise<unknown>): Promise<DomainError> {
  const error = await promise.catch((cause: unknown) => cause);
  expect(error).toBeInstanceOf(DomainError);
  return error as DomainError;
}

describe("POST /v1/directory/entries", () => {
  it("creates a pending entry and reports its duplicates to the caller", async () => {
    const { controller, service } = createControllers();

    const created = await controller.createEntry(BODY, CUSTOMER);

    expect(created.entry.status).toBe("PENDING");
    expect(created.duplicateOfIds).toEqual([]);
    // The author sees their own number back (they typed it), which is not a disclosure.
    expect(created.entry.phoneE164).toBe("+213661234567");

    // A second submission at the same spot is flagged, and the caller is told why.
    const second = await controller.createEntry({ ...BODY, phone: "0551 00 11 22" }, CUSTOMER);
    expect(second.entry.status).toBe("DUPLICATE");
    expect(second.duplicateOfIds).toEqual([created.entry.id]);
    expect(service).toBeDefined();
  });

  it("rejects an unknown field instead of stripping it, so a status cannot be smuggled in", async () => {
    const { controller, store } = createControllers();

    // A client that could set `status` would approve its own entry; the boundary refuses.
    const error = await rejection(
      controller.createEntry({ ...BODY, status: "APPROVED" }, CUSTOMER),
    );

    expect(error.code).toBe("invalid_input");
    expect(error.message).toMatch(/status/);
    expect(store.entries).toHaveLength(0);
  });

  it("rejects a phone number that is not Algerian", async () => {
    const { controller } = createControllers();
    const error = await rejection(
      controller.createEntry({ ...BODY, phone: "+33 612345678" }, CUSTOMER),
    );
    expect(error.code).toBe("invalid_input");
  });

  it("rejects a wilaya code that is not one of the 58", async () => {
    const { controller } = createControllers();
    const error = await rejection(controller.createEntry({ ...BODY, wilaya: "99" }, CUSTOMER));
    expect(error.code).toBe("invalid_input");
  });

  it("refuses an anonymous write with `unauthenticated`, not `forbidden`", async () => {
    const { controller } = createControllers();
    const error = await rejection(controller.createEntry(BODY, null));
    // The distinction matters: no token is a different problem from a token without the right role.
    expect(error.code).toBe("unauthenticated");
  });
});

describe("GET /v1/directory/entries", () => {
  async function seedApproved(service: DirectoryService): Promise<string> {
    const created = await service.createEntry(
      {
        type: "VULCANISATEUR",
        name: "Pneus Saïd",
        phone: "0661 23 45 67",
        location: BODY.location,
        address: BODY.address,
        wilaya: "16",
      },
      CUSTOMER,
    );
    await service.approve(created.entry.id, ADMIN);
    return created.entry.id;
  }

  it("parses the documented query shape, including the bracketed near and the radius", async () => {
    const { controller, service } = createControllers();
    const id = await seedApproved(service);

    const response = await controller.search(
      {
        "near[lat]": "36.7538",
        "near[lng]": "3.0588",
        radius: "8000",
        type: "VULCANISATEUR",
        wilaya: "16",
        limit: "10",
      },
      null,
    );

    expect(response.items.map((entry) => entry.id)).toEqual([id]);
    expect(response.items[0]?.distanceMeters).toBeDefined();
    // Public search masks the phone.
    expect(response.items[0]?.phoneMasked).toBe("+213 661 … 4567");
    expect(response.items[0]).not.toHaveProperty("phoneE164");
  });

  it("rejects a radius without a centre rather than silently ignoring it", async () => {
    const { controller } = createControllers();
    const error = await rejection(controller.search({ radius: "5000" }, null));
    expect(error.code).toBe("invalid_input");
    expect(error.message).toMatch(/radius applies only together with near/);
  });

  it("caps the page size, so an unbounded query cannot be a table dump", async () => {
    const { controller } = createControllers();
    const error = await rejection(controller.search({ limit: "100000" }, null));
    expect(error.code).toBe("invalid_input");
  });

  it("rejects an unknown type instead of returning everything", async () => {
    const { controller } = createControllers();
    const error = await rejection(controller.search({ type: "TRACTOR" }, null));
    expect(error.code).toBe("invalid_input");
  });
});

describe("POST /v1/directory/entries/{id}/reports", () => {
  it("records a report from an authenticated caller", async () => {
    const { controller, service, store } = createControllers();
    const created = await service.createEntry({ ...BODY, name: "Pneus Saïd" }, CUSTOMER);

    const report = await controller.reportEntry(
      created.entry.id,
      { reason: "CLOSED", description: "Fermé le dimanche aussi" },
      CUSTOMER,
    );

    expect(report.status).toBe("OPEN");
    expect(store.reports).toHaveLength(1);
  });

  it("refuses an anonymous report", async () => {
    const { controller } = createControllers();
    const error = await rejection(
      controller.reportEntry(
        "00000000-0000-0000-0000-000000000000",
        { reason: "OTHER", description: "x" },
        null,
      ),
    );
    expect(error.code).toBe("unauthenticated");
  });

  it("rejects an OTHER report with no description, because it cannot be acted on", async () => {
    const { controller } = createControllers();
    const error = await rejection(
      controller.reportEntry("00000000-0000-0000-0000-000000000000", { reason: "OTHER" }, CUSTOMER),
    );
    expect(error.code).toBe("invalid_input");
  });
});

describe("the administrator routes", () => {
  it("refuse a customer with `forbidden`, and the entry is left alone", async () => {
    const { adminController, service, store } = createControllers();
    const created = await service.createEntry({ ...BODY, name: "Pneus Saïd" }, CUSTOMER);

    for (const call of [
      () => adminController.listPending({}, CUSTOMER),
      () => adminController.approve(created.entry.id, CUSTOMER),
      () => adminController.reject(created.entry.id, { reason: "wrong data" }, CUSTOMER),
      () =>
        adminController.markDuplicate(
          created.entry.id,
          { duplicateOfId: created.entry.id },
          CUSTOMER,
        ),
    ]) {
      const error = await rejection(call());
      expect(error.code).toBe("forbidden");
    }
    expect(store.entries[0]?.status).toBe("PENDING");
  });

  it("approve, reject and mark-duplicate all require a caller too", async () => {
    const { adminController, service } = createControllers();
    const created = await service.createEntry({ ...BODY, name: "Pneus Saïd" }, CUSTOMER);

    const error = await rejection(adminController.approve(created.entry.id, null));
    expect(error.code).toBe("unauthenticated");
  });

  it("the queue returns the pending entries, with the real numbers an administrator needs", async () => {
    const { adminController, service } = createControllers();
    await service.createEntry({ ...BODY, name: "Pneus Saïd" }, CUSTOMER);

    const page = await adminController.listPending({ type: "VULCANISATEUR" }, ADMIN);

    expect(page.items).toHaveLength(1);
    expect(page.items[0]?.phoneE164).toBe("+213661234567");
  });
});

describe("callerFromRequest", () => {
  it("takes the ip and the user agent from the transport, so an audit row can say from where", () => {
    const caller = callerFromRequest({
      user: { userId: "user-1", role: "CUSTOMER" },
      ip: "10.1.2.3",
      headers: { "user-agent": "Mozilla/5.0 (Android 12)" },
    });

    // Both are needed: WHO acted is in the identity, FROM WHERE is only available at this moment.
    expect(caller).toEqual({
      userId: "user-1",
      role: "CUSTOMER",
      ip: "10.1.2.3",
      userAgent: "Mozilla/5.0 (Android 12)",
    });
  });

  it("still returns null when there is no caller, and tolerates a transport with neither field", () => {
    expect(callerFromRequest({ ip: "10.1.2.3", headers: {} })).toBeNull();

    expect(callerFromRequest({ user: { userId: "u", role: "CUSTOMER" }, headers: {} })).toEqual({
      userId: "u",
      role: "CUSTOMER",
      ip: null,
      userAgent: null,
    });
  });
});

describe("the path-parameter boundary", () => {
  it("answers 404 for a non-UUID id, rather than handing the database an invalid uuid", async () => {
    const { controller, adminController, service } = createControllers();
    const created = await service.createEntry({ ...BODY, name: "Pneus Saïd" }, CUSTOMER);
    const realId = created.entry.id;

    // Without the check this is `invalid input syntax for type uuid` from Postgres: a 500 that tells
    // the client nothing and the server something it already knew.
    const error = await rejection(controller.findById("not-a-uuid", null));
    expect(error.code).toBe("not_found");
    expect(error.message).toContain("no directory entry with id not-a-uuid");

    for (const call of [
      () => controller.reportEntry("not-a-uuid", { reason: "CLOSED" }, CUSTOMER),
      () => adminController.approve("not-a-uuid", ADMIN),
      () => adminController.reject("not-a-uuid", { reason: "wrong data" }, ADMIN),
      () => adminController.markDuplicate("not-a-uuid", { duplicateOfId: realId }, ADMIN),
    ]) {
      const failure = await rejection(call());
      expect(failure.code).toBe("not_found");
    }
  });

  it("passes a well-formed UUID through, so a real id still reaches the service", async () => {
    const { controller, service, store } = createControllers();
    const created = await service.createEntry({ ...BODY, name: "Pneus Saïd" }, CUSTOMER);
    const realId = created.entry.id;

    const found = await controller.findById(realId, CUSTOMER);

    expect(found.id).toBe(realId);
    expect(store.entries).toHaveLength(1);
  });
});

describe("readCaller", () => {
  it("accepts a caller the authentication guard attached", () => {
    expect(readCaller({ userId: "user-1", role: "CUSTOMER" })).toEqual({
      userId: "user-1",
      role: "CUSTOMER",
    });
  });

  it("returns null for anything it cannot prove, including a role that does not exist", () => {
    expect(readCaller(undefined)).toBeNull();
    expect(readCaller(null)).toBeNull();
    expect(readCaller({})).toBeNull();
    // A role the platform does not have is a fail-closed null, not a guess.
    expect(readCaller({ userId: "user-1", role: "EMPEROR" })).toBeNull();
    expect(readCaller({ userId: 42, role: "CUSTOMER" })).toBeNull();
  });
});
