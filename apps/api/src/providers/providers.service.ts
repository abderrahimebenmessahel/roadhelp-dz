/**
 * The configurable provider-document verification (docs/ASSUMPTIONS.md, PRD §6.2).
 *
 * The owner's decision this module implements: **which documents a provider must hand over is data,
 * not code.** The requirement rows are read at request time, so when a lawyer answers the licensing
 * question (docs/LEGAL-CHECKLIST.md §3) the answer is a row inserted by an administrator — and
 * `verificationStatus` changes output with no deploy and no code change. The integration test
 * `test/providers.integration.spec.ts` proves exactly that.
 *
 * The rule that constrains every word of this file (docs/LEGAL-CHECKLIST.md §3): the platform
 * RECORDS that a document was uploaded and which administrator reviewed it and when. It never asserts
 * that a licence, an insurance or a registration is VALID. So the status vocabulary is
 * "reviewed and approved", never "licence valid", and nothing here compares a document against a
 * government register — there is no such integration and inventing one would be the assertion the
 * platform is forbidden to make.
 */

import { Inject, Injectable, Logger } from "@nestjs/common";
import { randomUUID } from "node:crypto";
import { DomainError, type Clock, type ProviderClass, type ProviderStatus } from "@roadhelp/shared";
import type { Kysely } from "kysely";
import { DATABASE, type Database } from "../db/database.js";
import {
  AuditAction,
  AuditLogService,
  type AuditLogger,
  type Caller,
} from "../audit/audit-log.service.js";
import { CLOCK } from "../audit/clock.js";
import { DOCUMENT_STORAGE, documentObjectKey, type DocumentStorage } from "./document-storage.js";
import {
  type CreateDocumentRequirementInput,
  type CreateDocumentUploadUrlInput,
  type ReviewProviderDocumentInput,
  type SubmitProviderDocumentInput,
  type UpdateDocumentRequirementInput,
} from "./providers.schemas.js";
import {
  PROVIDER_STORE,
  type ProviderDocumentRecord,
  type ProviderRecord,
  type ProviderStore,
  type RequirementRecord,
} from "./providers.store.js";

/** How far ahead a document expiry is "expiring soon" (docs/DATA-MODEL.md §4: the warning job). */
export const EXPIRY_WINDOW_DAYS = 30;

const MS_PER_DAY = 86_400_000;

/**
 * What the platform says about one requirement for one provider.
 *
 * `SATISFIED` means "an administrator reviewed it and approved it" — not "valid", not "current",
 * not "verified against any register".
 */
export type RequirementState =
  | "SATISFIED"
  | "AWAITING_REVIEW"
  | "REJECTED"
  | "MISSING"
  | "NOT_SUBMITTED"
  | "EXPIRY_MISSING"
  | "EXPIRED";

export interface RequirementVerification {
  readonly requirementId: string;
  readonly documentType: string;
  readonly isRequired: boolean;
  readonly requiresExpiry: boolean;
  readonly descriptionAr: string | null;
  readonly descriptionFr: string | null;
  readonly state: RequirementState;
  /** The document the state is based on, when one exists. */
  readonly documentId: string | null;
  readonly expiresAt: Date | null;
  readonly expiringWithin30Days: boolean;
}

export interface ProviderVerificationStatus {
  readonly providerId: string;
  readonly providerClass: ProviderClass;
  readonly providerStatus: ProviderStatus;
  /** True when every REQUIRED, ACTIVE requirement for this class is reviewed and approved. */
  readonly isComplete: boolean;
  /** The document types still missing, for the provider app's checklist. */
  readonly missingDocumentTypes: readonly string[];
  readonly requirements: readonly RequirementVerification[];
}

export interface RequirementView {
  readonly id: string;
  readonly documentType: string;
  readonly isRequired: boolean;
  readonly appliesToProviderClass: ProviderClass | null;
  readonly requiresExpiry: boolean;
  readonly reviewStatus: string;
  readonly descriptionAr: string | null;
  readonly descriptionFr: string | null;
  readonly isActive: boolean;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

export interface DocumentUploadTarget {
  readonly objectKey: string;
  readonly url: string;
  readonly expiresAt: Date;
  readonly contentType: string;
}

export interface DocumentDownloadTarget {
  readonly url: string;
  readonly expiresAt: Date;
}

export interface ProviderDocumentView {
  readonly id: string;
  readonly requirementId: string;
  readonly storageKey: string;
  readonly status: string;
  readonly rejectionReason: string | null;
  readonly expiresAt: Date | null;
  readonly createdAt: Date;
}

/** A provider's own view of a document: the status, the reason, and when it was decided. */
export interface ReviewedDocumentView extends ProviderDocumentView {
  readonly reviewedAt: Date | null;
}

const ADMIN_ROLES: readonly Caller["role"][] = ["ADMIN", "SUPER_ADMIN"];
/**
 * Staff who may READ a provider's verification state and decide a DOCUMENT.
 *
 * A moderator reviews submitted documents and therefore has to see them; changing the provider's
 * STATUS, the document requirements, or anything about money is an administrator's action (Phase 5's
 * RBAC matrix). Keeping the two lists separate is what makes that a rule rather than a convention.
 */
const STAFF_ROLES: readonly Caller["role"][] = ["ADMIN", "SUPER_ADMIN", "MODERATOR"];

@Injectable()
export class ProvidersService {
  private readonly logger = new Logger(ProvidersService.name);

  constructor(
    @Inject(DATABASE) private readonly db: Kysely<Database>,
    @Inject(PROVIDER_STORE) private readonly store: ProviderStore,
    @Inject(AuditLogService) private readonly audit: AuditLogger,
    @Inject(CLOCK) private readonly clock: Clock,
    @Inject(DOCUMENT_STORAGE) private readonly storage: DocumentStorage,
  ) {}

  /**
   * The configured requirements — the list a lawyer's answer changes.
   *
   * Administrator-only: it also lists inactive rows' history through `reviewStatus`, which is
   * configuration detail, not something a provider app should be configuring.
   */
  async listRequirements(
    caller: Caller,
    providerClass?: ProviderClass,
  ): Promise<readonly RequirementView[]> {
    this.assertAdmin(caller);
    const requirements = await this.store.listRequirements(this.db, providerClass);
    return requirements.map(toRequirementView);
  }

  /** Add a document requirement. A new document type is this call, never a migration. */
  async createRequirement(
    input: CreateDocumentRequirementInput,
    caller: Caller,
  ): Promise<RequirementView> {
    this.assertAdmin(caller);
    const created = await this.db.transaction().execute(async (trx) => {
      const requirement = await this.store.insertRequirement(trx, {
        documentType: input.documentType,
        isRequired: input.isRequired,
        appliesToProviderClass: input.appliesToProviderClass,
        requiresExpiry: input.requiresExpiry,
        reviewStatus: input.reviewStatus,
        descriptionAr: input.descriptionAr,
        descriptionFr: input.descriptionFr,
        createdBy: caller.userId,
      });
      await this.audit.record(
        {
          action: AuditAction.documentRequirementCreated,
          entityType: "document_requirement",
          entityId: requirement.id,
          actorId: caller.userId,
          actorRole: caller.role,
          ip: caller.ip,
          userAgent: caller.userAgent,
          before: null,
          after: toRequirementView(requirement),
        },
        trx,
      );
      return requirement;
    });

    this.logger.log(
      `document requirement ${created.documentType} created by ${caller.userId} ` +
        `(required=${String(created.isRequired)}, class=${String(created.appliesToProviderClass)})`,
    );
    return toRequirementView(created);
  }

  /** Change a requirement's configuration, field by field, with an audit of what changed. */
  async updateRequirement(
    id: string,
    input: UpdateDocumentRequirementInput,
    caller: Caller,
  ): Promise<RequirementView> {
    this.assertAdmin(caller);
    const existing = await this.store.findRequirementById(this.db, id);
    if (existing === null) {
      throw new DomainError("not_found", `no document requirement with id ${id}`);
    }

    const updated = await this.db.transaction().execute(async (trx) => {
      const requirement = await this.store.updateRequirement(trx, id, input);
      if (requirement === null) return null;
      await this.audit.record(
        {
          action: AuditAction.documentRequirementUpdated,
          entityType: "document_requirement",
          entityId: id,
          actorId: caller.userId,
          actorRole: caller.role,
          ip: caller.ip,
          userAgent: caller.userAgent,
          before: toRequirementView(existing),
          after: toRequirementView(requirement),
        },
        trx,
      );
      return requirement;
    });

    if (updated === null) {
      throw new DomainError("not_found", `no document requirement with id ${id}`);
    }
    return toRequirementView(updated);
  }

  /**
   * Retire a requirement without deleting it.
   *
   * Requirements are never deleted: a document that was reviewed against a requirement is evidence,
   * and the schema's `RESTRICT` on `provider_documents.requirement_id` makes the deletion impossible
   * anyway. Deactivating keeps the history and stops asking providers for it.
   */
  async deactivateRequirement(id: string, caller: Caller): Promise<RequirementView> {
    this.assertAdmin(caller);
    const existing = await this.store.findRequirementById(this.db, id);
    if (existing === null) {
      throw new DomainError("not_found", `no document requirement with id ${id}`);
    }

    const deactivated = await this.db.transaction().execute(async (trx) => {
      const requirement = await this.store.updateRequirement(trx, id, { isActive: false });
      if (requirement === null) return null;
      await this.audit.record(
        {
          action: AuditAction.documentRequirementDeactivated,
          entityType: "document_requirement",
          entityId: id,
          actorId: caller.userId,
          actorRole: caller.role,
          ip: caller.ip,
          userAgent: caller.userAgent,
          before: toRequirementView(existing),
          after: toRequirementView(requirement),
        },
        trx,
      );
      return requirement;
    });

    if (deactivated === null) {
      throw new DomainError("not_found", `no document requirement with id ${id}`);
    }
    return toRequirementView(deactivated);
  }

  /**
   * Mint a pre-signed upload URL for one document.
   *
   * The object key is built here, on the server, from the authenticated provider's id: a client never
   * names its own key, which is what makes the later `submitDocument` check a real authorization.
   */
  async createUploadUrl(
    input: CreateDocumentUploadUrlInput,
    caller: Caller,
  ): Promise<DocumentUploadTarget> {
    const provider = await this.resolveOwnProvider(caller);
    const requirement = await this.store.findRequirementById(this.db, input.requirementId);
    if (requirement === null || !requirement.isActive) {
      throw new DomainError(
        "not_found",
        `no active document requirement with id ${input.requirementId}`,
      );
    }
    if (!appliesTo(requirement, provider.providerClass)) {
      throw new DomainError(
        "forbidden",
        `the ${requirement.documentType} requirement does not apply to a ${provider.providerClass} provider`,
      );
    }

    // The document id is minted here and becomes both the row's id and the object's key, so the key
    // exists before the row and the row can be found from the key.
    const objectKey = documentObjectKey(provider.id, requirement.id, randomUUID());
    const upload = await this.storage.createPresignedUpload(objectKey);
    return {
      objectKey: upload.objectKey,
      url: upload.url,
      expiresAt: upload.expiresAt,
      contentType: input.contentType,
    };
  }

  /**
   * Record that a provider uploaded a document.
   *
   * The storage key must name THIS provider and THIS requirement, which is the object-level
   * authorization on the object: a key belonging to somebody else is refused rather than recorded.
   */
  async submitDocument(
    input: SubmitProviderDocumentInput,
    caller: Caller,
  ): Promise<ProviderDocumentView> {
    const provider = await this.resolveOwnProvider(caller);
    const requirement = await this.store.findRequirementById(this.db, input.requirementId);
    if (requirement === null || !requirement.isActive) {
      throw new DomainError(
        "not_found",
        `no active document requirement with id ${input.requirementId}`,
      );
    }
    if (!appliesTo(requirement, provider.providerClass)) {
      throw new DomainError(
        "forbidden",
        `the ${requirement.documentType} requirement does not apply to a ${provider.providerClass} provider`,
      );
    }
    const expectedPrefix = `${documentObjectKey(provider.id, requirement.id, "").slice(0, -1)}/`;
    if (!input.storageKey.startsWith(expectedPrefix)) {
      throw new DomainError(
        "forbidden",
        "the storage key does not name this provider's document; request an upload URL first",
      );
    }
    // A requirement that demands an expiry gets one: an approved document with no expiry would leave
    // `verificationStatus` unable to say whether the thing still stands, which is a form of asserting.
    if (requirement.requiresExpiry && input.expiresAt === undefined) {
      throw new DomainError(
        "invalid_input",
        `the ${requirement.documentType} requirement requires an expiry date`,
      );
    }
    if (input.expiresAt !== undefined && input.expiresAt <= this.clock.now()) {
      throw new DomainError(
        "invalid_input",
        `expiresAt must be in the future; a document that has already expired is not evidence`,
      );
    }

    const document = await this.db.transaction().execute(async (trx) => {
      const created = await this.store.insertDocument(trx, {
        providerId: provider.id,
        requirementId: requirement.id,
        storageKey: input.storageKey,
        expiresAt: input.expiresAt ?? null,
      });
      await this.audit.record(
        {
          action: AuditAction.providerDocumentSubmitted,
          entityType: "provider_document",
          entityId: created.id,
          actorId: caller.userId,
          actorRole: caller.role,
          ip: caller.ip,
          userAgent: caller.userAgent,
          before: null,
          after: {
            requirementId: requirement.id,
            documentType: requirement.documentType,
            storageKey: created.storageKey,
            expiresAt: created.expiresAt,
          },
        },
        trx,
      );
      return created;
    });

    return toDocumentView(document);
  }

  /**
   * Mint a pre-signed download URL for one document.
   *
   * Administrators only (docs/SECURITY.md §3, I — Information disclosure): a provider document is a
   * copy of somebody's national ID, and access is a short-lived URL minted per request.
   */
  async createDownloadUrl(documentId: string, caller: Caller): Promise<DocumentDownloadTarget> {
    this.assertStaff(caller);
    const document = await this.store.findDocumentById(this.db, documentId);
    if (document === null) {
      throw new DomainError("not_found", `no provider document with id ${documentId}`);
    }
    const download = await this.storage.createPresignedDownload(document.storageKey);
    // Who opened a national-ID copy, and when, belongs in the append-only trail beside the decision
    // that approved it. The URL itself is NOT stored: it is a bearer credential with a short life
    // (Phase 5 security audit, LOW).
    await this.audit.record({
      action: AuditAction.providerDocumentDownloadUrlIssued,
      entityType: "provider_document",
      entityId: documentId,
      actorId: caller.userId,
      actorRole: caller.role,
      after: { providerId: document.providerId, requirementId: document.requirementId },
      ip: caller.ip ?? null,
      userAgent: caller.userAgent ?? null,
    });
    this.logger.debug(
      `pre-signed download for document ${documentId} minted for administrator ${caller.userId}`,
    );
    return { url: download.url, expiresAt: download.expiresAt };
  }

  /**
   * Review a document: APPROVED or REJECTED, with a mandatory reason for a rejection.
   *
   * The audit row records who decided, when, and what the previous status was — the whole audit duty
   * of a moderation action (docs/DATA-MODEL.md §10).
   */
  async reviewDocument(
    documentId: string,
    input: ReviewProviderDocumentInput,
    caller: Caller,
  ): Promise<ReviewedDocumentView> {
    this.assertStaff(caller);
    const existing = await this.store.findDocumentById(this.db, documentId);
    if (existing === null) {
      throw new DomainError("not_found", `no provider document with id ${documentId}`);
    }
    if (existing.status !== "PENDING") {
      throw new DomainError(
        "conflict",
        `document ${documentId} was already reviewed as ${existing.status}`,
      );
    }

    const reviewedAt = this.clock.now();
    const reviewed = await this.db.transaction().execute(async (trx) => {
      const changed = await this.store.reviewDocument(trx, documentId, {
        status: input.decision,
        rejectionReason: input.decision === "REJECTED" ? (input.reason ?? null) : null,
        reviewedBy: caller.userId,
        reviewedAt,
      });
      if (changed === null) return null;
      await this.audit.record(
        {
          action: AuditAction.providerDocumentReviewed,
          entityType: "provider_document",
          entityId: documentId,
          actorId: caller.userId,
          actorRole: caller.role,
          ip: caller.ip,
          userAgent: caller.userAgent,
          before: { status: existing.status, rejectionReason: existing.rejectionReason },
          after: {
            status: changed.status,
            rejectionReason: changed.rejectionReason,
            reviewedBy: caller.userId,
            reviewedAt: reviewedAt.toISOString(),
          },
        },
        trx,
      );
      return changed;
    });

    if (reviewed === null) {
      throw new DomainError(
        "conflict",
        `document ${documentId} changed while it was being reviewed; reload it and try again`,
      );
    }
    return { ...toDocumentView(reviewed), reviewedAt: reviewed.reviewedAt };
  }

  /**
   * The provider's verification status.
   *
   * Reads the requirement ROWS, so a document type an administrator adds after this code was written
   * shows up here — that is the owner's decision, and the integration test asserts it.
   *
   * `providerId` omitted means the caller's own provider; supplying one is an administrator's
   * action (the verification queue), and a caller who is not an administrator gets 403 rather than
   * being told whose provider it is.
   */
  async verificationStatus(
    caller: Caller,
    providerId?: string,
  ): Promise<ProviderVerificationStatus> {
    const provider = await this.resolveProviderScope(caller, providerId);

    const [requirements, documents] = await Promise.all([
      this.store.listRequirements(this.db, provider.providerClass),
      this.store.listLatestDocuments(this.db, provider.id),
    ]);

    const latestByRequirement = new Map<string, ProviderDocumentRecord>();
    for (const document of documents) {
      latestByRequirement.set(document.requirementId, document);
    }

    const now = this.clock.now();
    const expiringHorizon = new Date(now.getTime() + EXPIRY_WINDOW_DAYS * MS_PER_DAY);

    const requirementViews: RequirementVerification[] = [];
    const missingDocumentTypes: string[] = [];
    for (const requirement of requirements) {
      const document = latestByRequirement.get(requirement.id);
      const state = stateFor(requirement, document, now);
      if (requirement.isRequired && state !== "SATISFIED") {
        missingDocumentTypes.push(requirement.documentType);
      }
      const expiresAt = document?.expiresAt ?? null;
      requirementViews.push({
        requirementId: requirement.id,
        documentType: requirement.documentType,
        isRequired: requirement.isRequired,
        requiresExpiry: requirement.requiresExpiry,
        descriptionAr: requirement.descriptionAr,
        descriptionFr: requirement.descriptionFr,
        state,
        documentId: document?.id ?? null,
        expiresAt,
        expiringWithin30Days:
          state === "SATISFIED" &&
          expiresAt !== null &&
          expiresAt > now &&
          expiresAt <= expiringHorizon,
      });
    }

    return {
      providerId: provider.id,
      providerClass: provider.providerClass,
      providerStatus: provider.status,
      isComplete: missingDocumentTypes.length === 0,
      missingDocumentTypes,
      requirements: requirementViews,
    };
  }

  /**
   * Which provider a request is about.
   *
   * No `providerId` means "mine": the caller's own provider record. Supplying one is an
   * administrator's action, and a caller who is not an administrator gets 403 rather than being told
   * whose provider it is.
   */
  private async resolveProviderScope(
    caller: Caller,
    providerId: string | undefined,
  ): Promise<ProviderRecord> {
    if (providerId === undefined) {
      return this.resolveOwnProvider(caller);
    }
    this.assertStaff(caller);
    const provider = await this.store.findProviderById(this.db, providerId);
    if (provider === null) {
      throw new DomainError("not_found", `no provider with id ${providerId}`);
    }
    return provider;
  }

  private async resolveOwnProvider(caller: Caller): Promise<ProviderRecord> {
    const provider = await this.store.findProviderByUserId(this.db, caller.userId);
    if (provider === null) {
      throw new DomainError(
        "forbidden",
        "this action needs a provider account; a customer account cannot hold provider documents",
      );
    }
    return provider;
  }

  private assertAdmin(caller: Caller): void {
    if (!ADMIN_ROLES.includes(caller.role)) {
      throw new DomainError(
        "forbidden",
        "provider document verification is an administrator action; this request was recorded",
      );
    }
  }

  /** A moderator may see the queue and decide a document, but not change the provider's status. */
  private assertStaff(caller: Caller): void {
    if (!STAFF_ROLES.includes(caller.role)) {
      throw new DomainError("forbidden", "this action is limited to staff accounts");
    }
  }
}

/** A requirement applies to a provider when it is class-wide or names that class. */
function appliesTo(requirement: RequirementRecord, providerClass: ProviderClass): boolean {
  return requirement.appliesToProviderClass === null
    ? true
    : requirement.appliesToProviderClass === providerClass;
}

/**
 * The state of one requirement for one provider.
 *
 * The vocabulary is deliberate and never says "valid": the most this can report is that an
 * administrator reviewed a document and approved it (docs/LEGAL-CHECKLIST.md §3).
 */
function stateFor(
  requirement: RequirementRecord,
  document: ProviderDocumentRecord | undefined,
  now: Date,
): RequirementState {
  if (document === undefined) {
    return requirement.isRequired ? "MISSING" : "NOT_SUBMITTED";
  }
  if (document.status === "PENDING") return "AWAITING_REVIEW";
  if (document.status === "REJECTED") return "REJECTED";
  // APPROVED. An expiry the requirement demands but the document lacks is a gap the platform must
  // not paper over: it reports the gap instead of claiming the requirement is satisfied.
  if (requirement.requiresExpiry && document.expiresAt === null) return "EXPIRY_MISSING";
  if (document.expiresAt !== null && document.expiresAt <= now) return "EXPIRED";
  return "SATISFIED";
}

function toRequirementView(requirement: RequirementRecord): RequirementView {
  return {
    id: requirement.id,
    documentType: requirement.documentType,
    isRequired: requirement.isRequired,
    appliesToProviderClass: requirement.appliesToProviderClass,
    requiresExpiry: requirement.requiresExpiry,
    reviewStatus: requirement.reviewStatus,
    descriptionAr: requirement.descriptionAr,
    descriptionFr: requirement.descriptionFr,
    isActive: requirement.isActive,
    createdAt: requirement.createdAt,
    updatedAt: requirement.updatedAt,
  };
}

/**
 * The client-facing shape of a document.
 *
 * `reviewedBy` is deliberately absent: the reviewer's user id is an internal identifier, and a client
 * has no use for it (AGENTS.md §2.8, docs/SECURITY.md §3). Who decided, and when, is the audit log's
 * job — that is what a dispute reads.
 */
function toDocumentView(document: ProviderDocumentRecord): ProviderDocumentView {
  return {
    id: document.id,
    requirementId: document.requirementId,
    storageKey: document.storageKey,
    status: document.status,
    rejectionReason: document.rejectionReason,
    expiresAt: document.expiresAt,
    createdAt: document.createdAt,
  };
}
