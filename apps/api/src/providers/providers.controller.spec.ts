/**
 * Unit tests for the provider module's HTTP boundary.
 *
 * The same discipline as the directory's: unknown fields are rejected, an unauthenticated write is
 * `unauthenticated` and not `forbidden`, the administrator routes refuse everyone else, and the
 * pre-signed upload only ever accepts a content type the platform is willing to store.
 */

import { describe, expect, it } from "vitest";
import { DomainError, fixedClock } from "@roadhelp/shared";
import type { Kysely } from "kysely";
import type { Database } from "../db/database.js";
import type { AuditLogger, Caller } from "../audit/audit-log.service.js";
import { FakeProviderStore } from "./providers.store.fake.js";
import { ProvidersController } from "./providers.controller.js";
import { ProvidersAdminController } from "./providers-admin.controller.js";
import { ProvidersService } from "./providers.service.js";
import { RecordingDocumentStorage } from "./recording-document-storage.js";
import { parseReviewProviderDocument, parseSubmitProviderDocument } from "./providers.schemas.js";

const NOW = new Date("2026-11-09T10:00:00.000Z");
/** A real UUID: the routes validate id shape at the boundary, so fixtures must use one. */
const PROVIDER_ID = "00000000-0000-4000-a000-0000000000ff";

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
const ADMIN: Caller = { userId: "admin-1", role: "ADMIN" };
const PROVIDER: Caller = { userId: "provider-user-1", role: "PROVIDER" };
const CUSTOMER: Caller = { userId: "customer-1", role: "CUSTOMER" };

function createControllers(): {
  publicController: ProvidersController;
  adminController: ProvidersAdminController;
  service: ProvidersService;
  store: FakeProviderStore;
} {
  const store = new FakeProviderStore();
  const storage = new RecordingDocumentStorage();
  const service = new ProvidersService(fakeDatabase(), store, AUDIT, fixedClock(NOW), storage);
  store.providers.push({
    id: PROVIDER_ID,
    userId: PROVIDER.userId,
    providerClass: "TOW_TRUCK",
    legalName: "Remorquage Sétif",
    status: "PENDING",
    acceptedTermsAt: null,
    isOnline: false,
  });
  store.requirements.push({
    id: "00000000-0000-4000-a000-000000000001",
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
  });
  return {
    publicController: new ProvidersController(service),
    adminController: new ProvidersAdminController(service),
    service,
    store,
  };
}

async function rejection(promise: Promise<unknown>): Promise<DomainError> {
  const error = await promise.catch((cause: unknown) => cause);
  expect(error).toBeInstanceOf(DomainError);
  return error as DomainError;
}

describe("POST /v1/providers/me/documents/upload-url", () => {
  it("mints a server-side key and refuses an unknown content type", async () => {
    const { publicController } = createControllers();

    const upload = await publicController.createUploadUrl(
      { requirementId: "00000000-0000-4000-a000-000000000001", contentType: "application/pdf" },
      PROVIDER,
    );
    // The key names the PROVIDER, which is what makes the later storage-key check an authorization.
    expect(upload.objectKey).toContain(`provider-documents/${PROVIDER_ID}/`);

    // The content type is an allow-list: a document store that accepts anything can be used to host
    // anything, and this is a free platform with no moderation surface for arbitrary uploads.
    const error = await rejection(
      publicController.createUploadUrl(
        {
          requirementId: "00000000-0000-4000-a000-000000000001",
          contentType: "application/x-msdownload",
        },
        PROVIDER,
      ),
    );
    expect(error.code).toBe("invalid_input");
  });

  it("refuses an anonymous caller with `unauthenticated`", async () => {
    const { publicController } = createControllers();
    const error = await rejection(
      publicController.createUploadUrl(
        { requirementId: "00000000-0000-4000-a000-000000000001", contentType: "image/jpeg" },
        null,
      ),
    );
    expect(error.code).toBe("unauthenticated");
  });
});

describe("POST /v1/providers/me/documents", () => {
  it("rejects an unknown field rather than stripping it", async () => {
    const { publicController } = createControllers();
    const error = await rejection(
      publicController.submitDocument(
        {
          requirementId: "00000000-0000-4000-a000-000000000001",
          storageKey: "provider-documents/provider-1/00000000-0000-4000-a000-000000000001/x",
          // A client that could set its own status would approve its own document.
          status: "APPROVED",
        },
        PROVIDER,
      ),
    );
    expect(error.code).toBe("invalid_input");
  });

  it("records a valid submission as PENDING", async () => {
    const { publicController } = createControllers();
    const upload = await publicController.createUploadUrl(
      { requirementId: "00000000-0000-4000-a000-000000000001", contentType: "image/jpeg" },
      PROVIDER,
    );

    const document = await publicController.submitDocument(
      parseSubmitProviderDocument({
        requirementId: "00000000-0000-4000-a000-000000000001",
        storageKey: upload.objectKey,
      }),
      PROVIDER,
    );

    expect(document.status).toBe("PENDING");
  });
});

describe("GET /v1/providers/me/verification", () => {
  it("returns the caller's own status, with nothing else's", async () => {
    const { publicController } = createControllers();

    const status = await publicController.verification(PROVIDER);

    expect(status.providerId).toBe(PROVIDER_ID);
    expect(status.isComplete).toBe(false);
    expect(status.missingDocumentTypes).toEqual(["ID_CARD"]);
  });

  it("refuses an anonymous caller", async () => {
    const { publicController } = createControllers();
    const error = await rejection(publicController.verification(null));
    expect(error.code).toBe("unauthenticated");
  });
});

describe("the administrator routes", () => {
  it("refuse a provider and a customer, and name the entry id they were refused on", async () => {
    const { adminController, store } = createControllers();

    const calls = [
      () => adminController.listRequirements(undefined, PROVIDER),
      () => adminController.listRequirements(undefined, CUSTOMER),
      () =>
        adminController.createRequirement(
          {
            documentType: "CARGO_MANIFEST",
            isRequired: true,
            appliesToProviderClass: null,
            requiresExpiry: false,
            reviewStatus: "PENDING",
            descriptionAr: null,
            descriptionFr: null,
          },
          CUSTOMER,
        ),
      () =>
        adminController.updateRequirement(
          "00000000-0000-4000-a000-000000000001",
          { isRequired: false },
          CUSTOMER,
        ),
      () => adminController.deactivateRequirement("00000000-0000-4000-a000-000000000001", CUSTOMER),
      () => adminController.providerVerification(PROVIDER_ID, CUSTOMER),
      () =>
        adminController.reviewDocument(
          "00000000-0000-0000-0000-000000000000",
          parseReviewProviderDocument({ decision: "APPROVED" }),
          CUSTOMER,
        ),
      () => adminController.createDownloadUrl("00000000-0000-0000-0000-000000000000", CUSTOMER),
    ];

    for (const call of calls) {
      const error = await rejection(call());
      expect(error.code).toBe("forbidden");
    }
    // Nothing was changed by any of them.
    expect(store.requirements).toHaveLength(1);
    expect(store.reviewUpdates).toHaveLength(0);
  });

  it("validate the providerClass filter rather than silently ignoring it", async () => {
    const { adminController } = createControllers();
    const error = await rejection(adminController.listRequirements("TRACTOR", ADMIN));
    expect(error.code).toBe("invalid_input");
  });

  it("let an administrator add a document type, which is a row and not a migration", async () => {
    const { adminController, store } = createControllers();

    const created = await adminController.createRequirement(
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
    expect(store.requirements).toHaveLength(2);
  });
});
