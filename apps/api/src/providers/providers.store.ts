/**
 * The providers module's store port.
 *
 * The queries worth reading are in the Postgres implementation; this interface is the whole database
 * surface the service may touch. Two things it deliberately does NOT offer: deleting a requirement
 * (an administrator deactivates it, because a requirement with documents behind it is evidence
 * history) and re-deciding an approved document.
 */

import type { ProviderClass, ProviderStatus } from "@roadhelp/shared";
import type { Executor } from "../db/database.js";
import type { DocumentReviewStatus } from "../db/database.js";

export const PROVIDER_STORE = Symbol("PROVIDER_STORE");

export interface RequirementRecord {
  readonly id: string;
  readonly documentType: string;
  readonly isRequired: boolean;
  /** null = applies to every provider class. */
  readonly appliesToProviderClass: ProviderClass | null;
  readonly requiresExpiry: boolean;
  readonly reviewStatus: DocumentReviewStatus;
  readonly descriptionAr: string | null;
  readonly descriptionFr: string | null;
  readonly isActive: boolean;
  readonly createdBy: string | null;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

export interface NewRequirement {
  readonly documentType: string;
  readonly isRequired: boolean;
  readonly appliesToProviderClass: ProviderClass | null;
  readonly requiresExpiry: boolean;
  readonly reviewStatus: DocumentReviewStatus;
  readonly descriptionAr: string | null;
  readonly descriptionFr: string | null;
  readonly createdBy: string;
}

export interface RequirementUpdate {
  readonly isActive?: boolean | undefined;
  readonly isRequired?: boolean | undefined;
  readonly appliesToProviderClass?: ProviderClass | null | undefined;
  readonly requiresExpiry?: boolean | undefined;
  readonly reviewStatus?: DocumentReviewStatus | undefined;
  readonly descriptionAr?: string | null | undefined;
  readonly descriptionFr?: string | null | undefined;
}

export interface ProviderRecord {
  readonly id: string;
  readonly userId: string;
  readonly providerClass: ProviderClass;
  readonly legalName: string;
  readonly status: ProviderStatus;
  readonly acceptedTermsAt: Date | null;
  readonly isOnline: boolean;
}

export interface ProviderDocumentRecord {
  readonly id: string;
  readonly providerId: string;
  readonly requirementId: string;
  readonly storageKey: string;
  readonly status: DocumentReviewStatus;
  readonly rejectionReason: string | null;
  readonly expiresAt: Date | null;
  readonly reviewedBy: string | null;
  readonly reviewedAt: Date | null;
  readonly createdAt: Date;
}

export interface NewProviderDocument {
  readonly providerId: string;
  readonly requirementId: string;
  readonly storageKey: string;
  readonly expiresAt: Date | null;
}

/** A review decision, applied to a document that is still `PENDING`. */
export interface DocumentReviewUpdate {
  readonly status: "APPROVED" | "REJECTED";
  readonly rejectionReason: string | null;
  readonly reviewedBy: string;
  readonly reviewedAt: Date;
}

export interface ProviderStore {
  /** The active requirements, optionally narrowed to one provider class (null applies to all). */
  listRequirements(
    db: Executor,
    providerClass?: ProviderClass,
  ): Promise<readonly RequirementRecord[]>;
  findRequirementById(db: Executor, id: string): Promise<RequirementRecord | null>;
  insertRequirement(db: Executor, requirement: NewRequirement): Promise<RequirementRecord>;
  /** A partial update. Returns null when the requirement does not exist. */
  updateRequirement(
    db: Executor,
    id: string,
    update: RequirementUpdate,
  ): Promise<RequirementRecord | null>;
  findProviderById(db: Executor, id: string): Promise<ProviderRecord | null>;
  findProviderByUserId(db: Executor, userId: string): Promise<ProviderRecord | null>;
  insertDocument(db: Executor, document: NewProviderDocument): Promise<ProviderDocumentRecord>;
  findDocumentById(db: Executor, id: string): Promise<ProviderDocumentRecord | null>;
  /** The newest document per requirement for one provider: what `verificationStatus` reads. */
  listLatestDocuments(db: Executor, providerId: string): Promise<readonly ProviderDocumentRecord[]>;
  /**
   * Review a document that is still `PENDING`, or return null.
   *
   * The conditional UPDATE is what stops two administrators reviewing the same document twice (the
   * ADR-0015 mechanism, applied to reviews).
   */
  reviewDocument(
    db: Executor,
    id: string,
    update: DocumentReviewUpdate,
  ): Promise<ProviderDocumentRecord | null>;
}
