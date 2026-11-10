/**
 * An in-memory `ProviderStore` for unit tests.
 *
 * It models the SQL's contracts that the service depends on — the newest document per requirement, the
 * class filter, the conditional review — so the service's rules can be tested without a database. The
 * real SQL is proven by `test/providers.integration.spec.ts` against PostGIS/Postgres.
 */

import { randomUUID } from "node:crypto";
import type { Executor } from "../db/database.js";
import type {
  DocumentReviewUpdate,
  NewProviderDocument,
  NewRequirement,
  ProviderDocumentRecord,
  ProviderRecord,
  ProviderStore,
  RequirementRecord,
  RequirementUpdate,
} from "./providers.store.js";

export class FakeProviderStore implements ProviderStore {
  readonly requirements: RequirementRecord[] = [];
  readonly providers: ProviderRecord[] = [];
  readonly documents: ProviderDocumentRecord[] = [];
  readonly reviewUpdates: { id: string; update: DocumentReviewUpdate }[] = [];
  readonly requirementUpdates: { id: string; update: RequirementUpdate }[] = [];

  listRequirements(
    _db: Executor,
    providerClass?: ProviderRecord["providerClass"],
  ): Promise<readonly RequirementRecord[]> {
    // An in-memory fake has nothing to await, so each method resolves directly: `async` without an
    // `await` is a lint error for a reason (it hides a promise a reader thinks is pending work).
    return Promise.resolve(
      this.requirements
        .filter((requirement) => requirement.isActive)
        .filter(
          (requirement) =>
            providerClass === undefined ||
            requirement.appliesToProviderClass === null ||
            requirement.appliesToProviderClass === providerClass,
        )
        .sort((a, b) => a.documentType.localeCompare(b.documentType)),
    );
  }

  findRequirementById(_db: Executor, id: string): Promise<RequirementRecord | null> {
    return Promise.resolve(this.requirements.find((requirement) => requirement.id === id) ?? null);
  }

  insertRequirement(_db: Executor, requirement: NewRequirement): Promise<RequirementRecord> {
    const record: RequirementRecord = {
      id: randomUUID(),
      documentType: requirement.documentType,
      isRequired: requirement.isRequired,
      appliesToProviderClass: requirement.appliesToProviderClass,
      requiresExpiry: requirement.requiresExpiry,
      reviewStatus: requirement.reviewStatus,
      descriptionAr: requirement.descriptionAr,
      descriptionFr: requirement.descriptionFr,
      isActive: true,
      createdBy: requirement.createdBy,
      createdAt: new Date(),
      updatedAt: new Date(),
    };
    this.requirements.push(record);
    return Promise.resolve(record);
  }

  updateRequirement(
    _db: Executor,
    id: string,
    update: RequirementUpdate,
  ): Promise<RequirementRecord | null> {
    this.requirementUpdates.push({ id, update });
    const index = this.requirements.findIndex((requirement) => requirement.id === id);
    const existing = this.requirements[index];
    if (index < 0 || existing === undefined) return Promise.resolve(null);
    const changed: RequirementRecord = {
      ...existing,
      isActive: update.isActive ?? existing.isActive,
      isRequired: update.isRequired ?? existing.isRequired,
      appliesToProviderClass:
        update.appliesToProviderClass !== undefined
          ? update.appliesToProviderClass
          : existing.appliesToProviderClass,
      requiresExpiry: update.requiresExpiry ?? existing.requiresExpiry,
      reviewStatus: update.reviewStatus ?? existing.reviewStatus,
      descriptionAr:
        update.descriptionAr !== undefined ? update.descriptionAr : existing.descriptionAr,
      descriptionFr:
        update.descriptionFr !== undefined ? update.descriptionFr : existing.descriptionFr,
      updatedAt: new Date(),
    };
    this.requirements[index] = changed;
    return Promise.resolve(changed);
  }

  findProviderById(_db: Executor, id: string): Promise<ProviderRecord | null> {
    return Promise.resolve(this.providers.find((provider) => provider.id === id) ?? null);
  }

  findProviderByUserId(_db: Executor, userId: string): Promise<ProviderRecord | null> {
    return Promise.resolve(this.providers.find((provider) => provider.userId === userId) ?? null);
  }

  insertDocument(_db: Executor, document: NewProviderDocument): Promise<ProviderDocumentRecord> {
    const record: ProviderDocumentRecord = {
      id: randomUUID(),
      providerId: document.providerId,
      requirementId: document.requirementId,
      storageKey: document.storageKey,
      status: "PENDING",
      rejectionReason: null,
      expiresAt: document.expiresAt,
      reviewedBy: null,
      reviewedAt: null,
      createdAt: new Date(),
    };
    this.documents.push(record);
    return Promise.resolve(record);
  }

  findDocumentById(_db: Executor, id: string): Promise<ProviderDocumentRecord | null> {
    return Promise.resolve(this.documents.find((document) => document.id === id) ?? null);
  }

  listLatestDocuments(
    _db: Executor,
    providerId: string,
  ): Promise<readonly ProviderDocumentRecord[]> {
    const latest = new Map<string, ProviderDocumentRecord>();
    for (const document of this.documents) {
      if (document.providerId !== providerId) continue;
      const current = latest.get(document.requirementId);
      if (current === undefined || document.createdAt >= current.createdAt) {
        latest.set(document.requirementId, document);
      }
    }
    return Promise.resolve([...latest.values()]);
  }

  reviewDocument(
    _db: Executor,
    id: string,
    update: DocumentReviewUpdate,
  ): Promise<ProviderDocumentRecord | null> {
    this.reviewUpdates.push({ id, update });
    const index = this.documents.findIndex(
      (document) => document.id === id && document.status === "PENDING",
    );
    const existing = this.documents[index];
    if (index < 0 || existing === undefined) return Promise.resolve(null);
    const changed: ProviderDocumentRecord = {
      ...existing,
      status: update.status,
      rejectionReason: update.rejectionReason,
      reviewedBy: update.reviewedBy,
      reviewedAt: update.reviewedAt,
    };
    this.documents[index] = changed;
    return Promise.resolve(changed);
  }
}
