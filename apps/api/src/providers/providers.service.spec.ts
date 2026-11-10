/**
 * Unit tests for the provider-document verification rules.
 *
 * The test that matters most is `a new document requirement changes verificationStatus with no code
 * change`: the whole point of the owner's decision is that a lawyer's answer is a ROW, so the test
 * inserts one at runtime and asserts the status output changes. Everything else here covers the
 * authorization, the state vocabulary, and the audit trail.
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
import { FakeProviderStore } from "./providers.store.fake.js";
import {
  EXPIRY_WINDOW_DAYS,
  ProvidersService,
  type RequirementState,
} from "./providers.service.js";
import {
  parseCreateDocumentRequirement,
  parseReviewProviderDocument,
  parseSubmitProviderDocument,
} from "./providers.schemas.js";
import { RecordingDocumentStorage } from "./recording-document-storage.js";
import { documentObjectKey } from "./document-storage.js";

// The ids migration 004 seeds, so the fake store and the real migration agree.
const REQ_ID_CARD = "00000000-0000-4000-a000-000000000001";
const REQ_DRIVING_LICENCE = "00000000-0000-4000-a000-000000000002";
const REQ_TOWING_LICENCE = "00000000-0000-4000-a000-000000000003";
const REQ_TRUCK_PHOTO = "00000000-0000-4000-a000-000000000006";

const NOW = new Date("2026-11-09T10:00:00.000Z");
const CLOCK: Clock = fixedClock(NOW);

class RecordingAuditLogger implements AuditLogger {
  readonly entries: AuditEntry[] = [];
  record(entry: AuditEntry): Promise<void> {
    this.entries.push(entry);
    return Promise.resolve();
  }
}

function fakeDatabase(): Kysely<Database> {
  const db = {
    transaction: () => ({
      execute: <T>(callback: (trx: Kysely<Database>) => Promise<T>): Promise<T> =>
        callback(db as unknown as Kysely<Database>),
    }),
  };
  return db as unknown as Kysely<Database>;
}

const ADMIN: Caller = { userId: "admin-1", role: "ADMIN" };
const PROVIDER: Caller = { userId: "provider-user-1", role: "PROVIDER" };
const CUSTOMER: Caller = { userId: "customer-1", role: "CUSTOMER" };

interface Harness {
  readonly service: ProvidersService;
  readonly store: FakeProviderStore;
  readonly storage: RecordingDocumentStorage;
  readonly audit: RecordingAuditLogger;
}

function createHarness(): Harness {
  const store = new FakeProviderStore();
  const storage = new RecordingDocumentStorage();
  const audit = new RecordingAuditLogger();
  const service = new ProvidersService(fakeDatabase(), store, audit, CLOCK, storage);

  // A tow-truck provider with its own user account.
  store.providers.push({
    id: "provider-1",
    userId: PROVIDER.userId,
    providerClass: "TOW_TRUCK",
    legalName: "Remorquage Sétif",
    status: "PENDING",
    acceptedTermsAt: null,
    isOnline: false,
  });

  // The seeded defaults, as migration 004 writes them.
  store.requirements.push(
    {
      id: REQ_ID_CARD,
      documentType: "ID_CARD",
      isRequired: true,
      appliesToProviderClass: null,
      requiresExpiry: false,
      reviewStatus: "APPROVED",
      descriptionAr: "بطاقة التعريف الوطنية",
      descriptionFr: "Carte d'identité nationale",
      isActive: true,
      createdBy: ADMIN.userId,
      createdAt: NOW,
      updatedAt: NOW,
    },
    {
      id: REQ_DRIVING_LICENCE,
      documentType: "DRIVING_LICENCE",
      isRequired: true,
      appliesToProviderClass: null,
      requiresExpiry: true,
      reviewStatus: "APPROVED",
      descriptionAr: "رخصة السياقة",
      descriptionFr: "Permis de conduire",
      isActive: true,
      createdBy: ADMIN.userId,
      createdAt: NOW,
      updatedAt: NOW,
    },
    {
      id: REQ_TOWING_LICENCE,
      documentType: "TOWING_LICENCE",
      isRequired: true,
      appliesToProviderClass: "TOW_TRUCK",
      requiresExpiry: true,
      reviewStatus: "APPROVED",
      descriptionAr: "رخصة أو اعتماد قرض السيارات",
      descriptionFr: "Licence ou agrément de remorquage",
      isActive: true,
      createdBy: ADMIN.userId,
      createdAt: NOW,
      updatedAt: NOW,
    },
    {
      // Optional, and only for tow trucks: the photo helps the customer recognise the vehicle.
      id: REQ_TRUCK_PHOTO,
      documentType: "TRUCK_PHOTO",
      isRequired: false,
      appliesToProviderClass: "TOW_TRUCK",
      requiresExpiry: false,
      reviewStatus: "APPROVED",
      descriptionAr: "صورة للشاحنة",
      descriptionFr: "Photo du camion",
      isActive: true,
      createdBy: ADMIN.userId,
      createdAt: NOW,
      updatedAt: NOW,
    },
  );

  return { service, store, storage, audit };
}

async function rejection(promise: Promise<unknown>): Promise<DomainError> {
  const error = await promise.catch((cause: unknown) => cause);
  expect(error).toBeInstanceOf(DomainError);
  return error as DomainError;
}

describe("listRequirements", () => {
  it("is administrator-only, so a provider cannot see the configuration", async () => {
    const { service } = createHarness();
    const error = await rejection(service.listRequirements(PROVIDER));
    expect(error.code).toBe("forbidden");
  });

  it("returns the active requirements for a provider class, including the class-wide ones", async () => {
    const { service } = createHarness();

    const all = await service.listRequirements(ADMIN);
    expect(all.map((requirement) => requirement.documentType)).toEqual([
      "DRIVING_LICENCE",
      "ID_CARD",
      "TOWING_LICENCE",
      "TRUCK_PHOTO",
    ]);

    // A mobile mechanic is not asked for a towing licence or a truck photo.
    const mechanic = await service.listRequirements(ADMIN, "MOBILE_MECHANIC");
    expect(mechanic.map((requirement) => requirement.documentType)).toEqual([
      "DRIVING_LICENCE",
      "ID_CARD",
    ]);
  });

  it("hides an inactive requirement, so a retired document is not asked for", async () => {
    const { service, store } = createHarness();
    store.requirements[2] = {
      ...(store.requirements[2] as (typeof store.requirements)[number]),
      isActive: false,
    };

    const active = await service.listRequirements(ADMIN, "TOW_TRUCK");

    expect(active.map((requirement) => requirement.documentType)).not.toContain("TOWING_LICENCE");
  });
});

describe("createRequirement / updateRequirement / deactivateRequirement", () => {
  it("adds a brand-new document type as a row, and audits it", async () => {
    const { service, store, audit } = createHarness();

    const created = await service.createRequirement(
      {
        documentType: "CARGO_MANIFEST",
        isRequired: true,
        appliesToProviderClass: "TOW_TRUCK",
        requiresExpiry: false,
        reviewStatus: "PENDING",
        descriptionAr: "بيان الحمولة",
        descriptionFr: "Manifeste de chargement",
      },
      ADMIN,
    );

    expect(created.documentType).toBe("CARGO_MANIFEST");
    expect(store.requirements).toHaveLength(5);
    expect(audit.entries.at(-1)?.action).toBe(AuditAction.documentRequirementCreated);
    expect(audit.entries.at(-1)?.entityId).toBe(created.id);
  });

  it("refuses a document type that is not upper-snake-case, the shape the schema CHECK enforces", () => {
    const { store } = createHarness();
    // The rule lives at the boundary (the parser), so it is asserted there: a client that sends a
    // lowercase or spaced type gets a 400 naming the problem, not a constraint violation later.
    expect(() =>
      parseCreateDocumentRequirement({
        documentType: "cargo manifest",
        isRequired: false,
        appliesToProviderClass: null,
        requiresExpiry: false,
        reviewStatus: "PENDING",
        descriptionAr: null,
        descriptionFr: null,
      }),
    ).toThrow(/UPPER_SNAKE_CASE/);
    expect(store.requirements).toHaveLength(4);
  });

  it("updates only the fields that were sent, and audits before and after", async () => {
    const { service, store, audit } = createHarness();

    const updated = await service.updateRequirement(REQ_TRUCK_PHOTO, { isRequired: true }, ADMIN);

    expect(updated.isRequired).toBe(true);
    // The fields that were not sent are untouched.
    expect(updated.requiresExpiry).toBe(false);
    expect(updated.appliesToProviderClass).toBe("TOW_TRUCK");
    const auditEntry = audit.entries.at(-1);
    expect(auditEntry?.action).toBe(AuditAction.documentRequirementUpdated);
    expect(auditEntry?.before).toMatchObject({ isRequired: false });
    expect(auditEntry?.after).toMatchObject({ isRequired: true });
    expect(store.requirementUpdates).toHaveLength(1);
  });

  it("deactivates without deleting, because a reviewed requirement is evidence history", async () => {
    const { service, store, audit } = createHarness();

    const deactivated = await service.deactivateRequirement(REQ_TRUCK_PHOTO, ADMIN);

    expect(deactivated.isActive).toBe(false);
    expect(store.requirements).toHaveLength(4);
    expect(audit.entries.at(-1)?.action).toBe(AuditAction.documentRequirementDeactivated);
  });

  it("refuses an update on a requirement that does not exist", async () => {
    const { service } = createHarness();
    const error = await rejection(
      service.updateRequirement(
        "00000000-0000-0000-0000-000000000000",
        { isRequired: true },
        ADMIN,
      ),
    );
    expect(error.code).toBe("not_found");
  });
});

describe("verificationStatus", () => {
  it("reads the requirement rows, so a new document type changes the output with no code change", async () => {
    const { service, store } = createHarness();

    // Everything required is reviewed and approved: the provider is complete.
    await service.reviewDocument(
      await submit(service, store, REQ_ID_CARD),
      parseReviewProviderDocument({ decision: "APPROVED" }),
      ADMIN,
    );
    await service.reviewDocument(
      await submit(service, store, REQ_DRIVING_LICENCE, futureDate(400)),
      parseReviewProviderDocument({ decision: "APPROVED" }),
      ADMIN,
    );
    await service.reviewDocument(
      await submit(service, store, REQ_TOWING_LICENCE, futureDate(400)),
      parseReviewProviderDocument({ decision: "APPROVED" }),
      ADMIN,
    );
    const before = await service.verificationStatus(PROVIDER);
    expect(before.isComplete).toBe(true);
    expect(before.missingDocumentTypes).toEqual([]);

    // A lawyer answers: every tow-truck provider must also hand over a cargo manifest.
    await service.createRequirement(
      {
        documentType: "CARGO_MANIFEST",
        isRequired: true,
        appliesToProviderClass: "TOW_TRUCK",
        requiresExpiry: false,
        reviewStatus: "PENDING",
        descriptionAr: "بيان الحمولة",
        descriptionFr: "Manifeste de chargement",
      },
      ADMIN,
    );

    // No deploy, no code change: the same call now reports the new requirement as missing.
    const after = await service.verificationStatus(PROVIDER);
    expect(after.isComplete).toBe(false);
    expect(after.missingDocumentTypes).toEqual(["CARGO_MANIFEST"]);
    expect(after.requirements.map((requirement) => requirement.documentType)).toContain(
      "CARGO_MANIFEST",
    );
  });

  it("reports each state in the reviewed-and-approved vocabulary, never 'valid'", async () => {
    const { service, store } = createHarness();

    // NOT_SUBMITTED: the optional truck photo nobody has uploaded.
    // MISSING: the required ID card nobody has uploaded.
    const empty = await service.verificationStatus(PROVIDER);
    const states = new Map(empty.requirements.map((r) => [r.documentType, r.state]));
    expect(states.get("TRUCK_PHOTO")).toBe<RequirementState>("NOT_SUBMITTED");
    expect(states.get("ID_CARD")).toBe<RequirementState>("MISSING");

    // AWAITING_REVIEW, then SATISFIED.
    const idDocument = await submit(service, store, REQ_ID_CARD);
    expect(
      (await service.verificationStatus(PROVIDER)).requirements.find(
        (r) => r.documentType === "ID_CARD",
      )?.state,
    ).toBe<RequirementState>("AWAITING_REVIEW");
    await service.reviewDocument(
      idDocument,
      parseReviewProviderDocument({ decision: "APPROVED" }),
      ADMIN,
    );
    expect(
      (await service.verificationStatus(PROVIDER)).requirements.find(
        (r) => r.documentType === "ID_CARD",
      )?.state,
    ).toBe<RequirementState>("SATISFIED");

    // REJECTED: the review said no, and that is what the provider is told.
    const licence = await submit(service, store, REQ_DRIVING_LICENCE, futureDate(400));
    await service.reviewDocument(
      licence,
      parseReviewProviderDocument({ decision: "REJECTED", reason: "illisible" }),
      ADMIN,
    );
    const rejected = await service.verificationStatus(PROVIDER);
    expect(rejected.requirements.find((r) => r.documentType === "DRIVING_LICENCE")?.state).toBe(
      "REJECTED",
    );
    // Nowhere in the vocabulary is there a claim that anything is valid.
    for (const requirement of rejected.requirements) {
      expect(requirement.state).not.toBe("VALID");
      expect(requirement.state).not.toBe("LICENCE_VALID");
    }
  });

  it("flags a document that expires within 30 days, and one that already has", async () => {
    const { service, store } = createHarness();

    const soon = await submit(
      service,
      store,
      REQ_DRIVING_LICENCE,
      futureDate(EXPIRY_WINDOW_DAYS - 1),
    );
    await service.reviewDocument(
      soon,
      parseReviewProviderDocument({ decision: "APPROVED" }),
      ADMIN,
    );
    const gone = await submit(service, store, REQ_TOWING_LICENCE, futureDate(10));
    await service.reviewDocument(
      gone,
      parseReviewProviderDocument({ decision: "APPROVED" }),
      ADMIN,
    );
    // Expire it by hand: the clock is fixed, so an already-past date is the EXPIRED case.
    const index = store.documents.findIndex((document) => document.id === gone);
    store.documents[index] = {
      ...(store.documents[index] as (typeof store.documents)[number]),
      expiresAt: new Date(NOW.getTime() - 1),
    };

    const status = await service.verificationStatus(PROVIDER);
    expect(status.requirements.find((r) => r.documentType === "DRIVING_LICENCE")).toMatchObject({
      state: "SATISFIED",
      expiringWithin30Days: true,
    });
    expect(status.requirements.find((r) => r.documentType === "TOWING_LICENCE")?.state).toBe(
      "EXPIRED",
    );
  });

  it("reports EXPIRY_MISSING when a requirement demands an expiry the document does not have", async () => {
    const { service, store } = createHarness();
    // A document can arrive approved-before-expiry was demanded (or an importer can write the gap);
    // the platform reports the gap instead of claiming the requirement is satisfied.
    const document = await submit(service, store, REQ_DRIVING_LICENCE, futureDate(400));
    store.documents[0] = {
      ...(store.documents[0] as (typeof store.documents)[number]),
      expiresAt: null,
    };
    await service.reviewDocument(
      document,
      parseReviewProviderDocument({ decision: "APPROVED" }),
      ADMIN,
    );

    const status = await service.verificationStatus(PROVIDER);
    // The platform reports the gap rather than claiming the requirement is satisfied.
    expect(status.requirements.find((r) => r.documentType === "DRIVING_LICENCE")?.state).toBe(
      "EXPIRY_MISSING",
    );
  });

  it("lets an administrator read any provider's status, and refuses everyone else", async () => {
    const { service } = createHarness();

    const asAdmin = await service.verificationStatus(ADMIN, "provider-1");
    expect(asAdmin.providerId).toBe("provider-1");
    expect(asAdmin.providerClass).toBe("TOW_TRUCK");

    const asOtherProvider: Caller = { userId: "provider-user-2", role: "PROVIDER" };
    const error = await rejection(service.verificationStatus(asOtherProvider, "provider-1"));
    expect(error.code).toBe("forbidden");
  });

  it("refuses a caller whose account is not a provider rather than reporting an empty status", async () => {
    const { service } = createHarness();
    const customerWithNoProvider: Caller = { userId: "not-a-provider", role: "CUSTOMER" };
    const error = await rejection(service.verificationStatus(customerWithNoProvider));
    expect(error.code).toBe("forbidden");
  });
});

describe("submitDocument", () => {
  it("records a PENDING document and audits the submission", async () => {
    const { service, store, audit } = createHarness();
    const upload = await service.createUploadUrl(
      { requirementId: REQ_ID_CARD, contentType: "image/jpeg" },
      PROVIDER,
    );

    const document = await service.submitDocument(
      parseSubmitProviderDocument({
        requirementId: REQ_ID_CARD,
        storageKey: upload.objectKey,
      }),
      PROVIDER,
    );

    expect(document.status).toBe("PENDING");
    expect(document.storageKey).toBe(upload.objectKey);
    expect(store.documents).toHaveLength(1);
    expect(audit.entries.at(-1)?.action).toBe(AuditAction.providerDocumentSubmitted);
  });

  it("refuses a storage key that does not name this provider", async () => {
    const { service, store } = createHarness();

    const error = await rejection(
      service.submitDocument(
        parseSubmitProviderDocument({
          requirementId: REQ_ID_CARD,
          // Another provider's key: the object-level authorization that stops a client recording
          // somebody else's document against itself.
          storageKey: "provider-documents/someone-else/req-id-card/abc",
        }),
        PROVIDER,
      ),
    );

    expect(error.code).toBe("forbidden");
    expect(store.documents).toHaveLength(0);
  });

  it("requires an expiry when the requirement says the document has one", async () => {
    const { service, store } = createHarness();
    const upload = await service.createUploadUrl(
      { requirementId: REQ_DRIVING_LICENCE, contentType: "image/jpeg" },
      PROVIDER,
    );

    const error = await rejection(
      service.submitDocument(
        parseSubmitProviderDocument({
          requirementId: REQ_DRIVING_LICENCE,
          storageKey: upload.objectKey,
        }),
        PROVIDER,
      ),
    );

    expect(error.code).toBe("invalid_input");
    expect(error.message).toMatch(/requires an expiry date/);
    expect(store.documents).toHaveLength(0);
  });

  it("rejects a document that has already expired", async () => {
    const { service } = createHarness();
    const upload = await service.createUploadUrl(
      { requirementId: REQ_DRIVING_LICENCE, contentType: "image/jpeg" },
      PROVIDER,
    );

    const error = await rejection(
      service.submitDocument(
        parseSubmitProviderDocument({
          requirementId: REQ_DRIVING_LICENCE,
          storageKey: upload.objectKey,
          expiresAt: new Date(NOW.getTime() - 60_000),
        }),
        PROVIDER,
      ),
    );

    expect(error.code).toBe("invalid_input");
    expect(error.message).toMatch(/must be in the future/);
  });

  it("refuses a requirement that does not apply to this provider's class", async () => {
    const { service } = createHarness();
    const error = await rejection(
      service.createUploadUrl(
        { requirementId: REQ_TOWING_LICENCE, contentType: "image/jpeg" },
        { userId: "customer-1", role: "PROVIDER" },
      ),
    );
    // The caller is not a provider at all, so there is no class to compare against.
    expect(error.code).toBe("forbidden");
  });

  it("refuses a customer account, which cannot hold provider documents", async () => {
    const { service } = createHarness();
    const error = await rejection(
      service.createUploadUrl({ requirementId: REQ_ID_CARD, contentType: "image/jpeg" }, CUSTOMER),
    );
    expect(error.code).toBe("forbidden");
  });
});

describe("createUploadUrl", () => {
  it("mints an object key that names this provider, and a pre-signed URL for it", async () => {
    const { service, storage } = createHarness();

    const upload = await service.createUploadUrl(
      { requirementId: REQ_ID_CARD, contentType: "image/jpeg" },
      PROVIDER,
    );

    expect(upload.objectKey.startsWith(documentObjectKey("provider-1", REQ_ID_CARD, ""))).toBe(
      true,
    );
    expect(storage.presigned).toEqual([
      { operation: "upload", objectKey: upload.objectKey, url: expect.any(String) },
    ]);
  });

  it("refuses an inactive requirement", async () => {
    const { service, store } = createHarness();
    store.requirements[0] = {
      ...(store.requirements[0] as (typeof store.requirements)[number]),
      isActive: false,
    };

    const error = await rejection(
      service.createUploadUrl({ requirementId: REQ_ID_CARD, contentType: "image/jpeg" }, PROVIDER),
    );

    expect(error.code).toBe("not_found");
  });

  it("refuses a requirement that does not apply to a mobile mechanic", async () => {
    const { service, store } = createHarness();
    store.providers[0] = {
      ...(store.providers[0] as (typeof store.providers)[number]),
      providerClass: "MOBILE_MECHANIC",
    };

    const error = await rejection(
      service.createUploadUrl(
        { requirementId: REQ_TOWING_LICENCE, contentType: "image/jpeg" },
        PROVIDER,
      ),
    );

    expect(error.code).toBe("forbidden");
    expect(error.message).toMatch(/does not apply to a MOBILE_MECHANIC/);
  });
});

describe("reviewDocument", () => {
  it("is administrator-only, and a rejection carries its reason", async () => {
    const { service, store, audit } = createHarness();
    const document = await submit(service, store, REQ_ID_CARD);

    const error = await rejection(
      service.reviewDocument(
        document,
        parseReviewProviderDocument({ decision: "REJECTED", reason: "illisible" }),
        PROVIDER,
      ),
    );
    expect(error.code).toBe("forbidden");

    const reviewed = await service.reviewDocument(
      document,
      parseReviewProviderDocument({ decision: "REJECTED", reason: "illisible" }),
      ADMIN,
    );

    expect(reviewed.status).toBe("REJECTED");
    expect(reviewed.rejectionReason).toBe("illisible");
    expect(reviewed.reviewedAt).toEqual(NOW);
    // The reviewer's identity is NOT in the client-facing view (an internal id, AGENTS.md §2.8); the
    // audit row is where it belongs, and where a dispute will look for it.
    expect(reviewed).not.toHaveProperty("reviewedBy");
    const auditEntry = audit.entries.at(-1);
    expect(auditEntry?.action).toBe(AuditAction.providerDocumentReviewed);
    expect(auditEntry?.before).toMatchObject({ status: "PENDING" });
    expect(auditEntry?.after).toMatchObject({ status: "REJECTED", reviewedBy: ADMIN.userId });
  });

  it("refuses a second review of the same document", async () => {
    const { service, store } = createHarness();
    const document = await submit(service, store, REQ_ID_CARD);
    await service.reviewDocument(
      document,
      parseReviewProviderDocument({ decision: "APPROVED" }),
      ADMIN,
    );

    const error = await rejection(
      service.reviewDocument(
        document,
        parseReviewProviderDocument({ decision: "APPROVED" }),
        ADMIN,
      ),
    );

    expect(error.code).toBe("conflict");
    expect(store.reviewUpdates).toHaveLength(1);
  });

  it("reports a missing document as not_found", async () => {
    const { service } = createHarness();
    const error = await rejection(
      service.reviewDocument(
        "00000000-0000-0000-0000-000000000000",
        parseReviewProviderDocument({ decision: "APPROVED" }),
        ADMIN,
      ),
    );
    expect(error.code).toBe("not_found");
  });
});

describe("createDownloadUrl", () => {
  it("is administrator-only and reads the stored key, never a client-supplied one", async () => {
    const { service, store, storage } = createHarness();
    const document = await submit(service, store, REQ_ID_CARD);

    const error = await rejection(service.createDownloadUrl(document, PROVIDER));
    expect(error.code).toBe("forbidden");

    const download = await service.createDownloadUrl(document, ADMIN);
    // The URL names the key the row stored: the service never invents a key from the request.
    const stored = store.documents.find((row) => row.id === document);
    expect(stored?.storageKey).toBeDefined();
    expect(download.url).toContain(String(stored?.storageKey));
    expect(storage.presigned.at(-1)).toMatchObject({ operation: "download" });
  });

  it("reports a missing document as not_found", async () => {
    const { service } = createHarness();
    const error = await rejection(
      service.createDownloadUrl("00000000-0000-0000-0000-000000000000", ADMIN),
    );
    expect(error.code).toBe("not_found");
  });
});

/**
 * Submit one document through the public flow — upload URL, then record — so the tests exercise the
 * real path rather than reaching into the store.
 */
async function submit(
  service: ProvidersService,
  store: FakeProviderStore,
  requirementId: string,
  expiresAt?: Date,
): Promise<string> {
  const upload = await service.createUploadUrl(
    { requirementId, contentType: "image/jpeg" },
    PROVIDER,
  );
  const document = await service.submitDocument(
    parseSubmitProviderDocument({
      requirementId,
      storageKey: upload.objectKey,
      ...(expiresAt === undefined ? {} : { expiresAt }),
    }),
    PROVIDER,
  );
  expect(store.documents).toContainEqual(expect.objectContaining({ id: document.id }));
  return document.id;
}

function futureDate(days: number): Date {
  return new Date(NOW.getTime() + days * 86_400_000);
}
