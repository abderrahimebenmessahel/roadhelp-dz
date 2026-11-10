/**
 * The providers store, against PostgreSQL (ADR-0003).
 *
 * The two statements this file exists to get right:
 *
 *  1. `listRequirements` — the admin-configured list. It is a plain query, and that is the point: a
 *     document type is a row, so `verificationStatus` reads whatever the administrator configured and
 *     a new type never needs a code change (docs/ASSUMPTIONS.md).
 *  2. `listLatestDocuments` — DISTINCT ON (requirement_id) ordered by created_at DESC, so the newest
 *     submission per requirement is one row rather than a per-requirement round trip. The status of
 *     the newest document is the status of the requirement for that provider.
 */

import { Injectable } from "@nestjs/common";
import { sql, type Kysely } from "kysely";
import type { Database, DocumentReviewStatus, Executor, ProviderClass } from "../db/database.js";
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

const REQUIREMENT_COLUMNS = sql`
  id, document_type, is_required, applies_to_provider_class, requires_expiry,
  review_status, description_ar, description_fr, is_active, created_by, created_at, updated_at
`;

function toRequirement(row: Record<string, unknown>): RequirementRecord {
  return {
    id: String(row["id"]),
    documentType: String(row["document_type"]),
    isRequired: row["is_required"] === true,
    appliesToProviderClass:
      row["applies_to_provider_class"] === null
        ? null
        : (String(row["applies_to_provider_class"]) as ProviderClass),
    requiresExpiry: row["requires_expiry"] === true,
    reviewStatus: String(row["review_status"]) as DocumentReviewStatus,
    descriptionAr: row["description_ar"] === null ? null : String(row["description_ar"]),
    descriptionFr: row["description_fr"] === null ? null : String(row["description_fr"]),
    isActive: row["is_active"] === true,
    createdBy: row["created_by"] === null ? null : String(row["created_by"]),
    createdAt: new Date(String(row["created_at"])),
    updatedAt: new Date(String(row["updated_at"])),
  };
}

function toDocument(row: Record<string, unknown>): ProviderDocumentRecord {
  return {
    id: String(row["id"]),
    providerId: String(row["provider_id"]),
    requirementId: String(row["requirement_id"]),
    storageKey: String(row["storage_key"]),
    status: String(row["status"]) as DocumentReviewStatus,
    rejectionReason: row["rejection_reason"] === null ? null : String(row["rejection_reason"]),
    expiresAt: row["expires_at"] === null ? null : new Date(String(row["expires_at"])),
    reviewedBy: row["reviewed_by"] === null ? null : String(row["reviewed_by"]),
    reviewedAt: row["reviewed_at"] === null ? null : new Date(String(row["reviewed_at"])),
    createdAt: new Date(String(row["created_at"])),
  };
}

@Injectable()
export class PostgresProviderStore implements ProviderStore {
  constructor(private readonly db: Kysely<Database>) {}

  async listRequirements(
    db: Executor,
    providerClass?: ProviderClass,
  ): Promise<readonly RequirementRecord[]> {
    // Inactive requirements are not in the list at all: they are historical configuration, and a
    // provider should never be asked for a document the platform has retired.
    const conditions = [sql`is_active = true`];
    if (providerClass !== undefined) {
      // null "applies to" columns mean every class, so they always pass the filter.
      conditions.push(
        sql`(applies_to_provider_class IS NULL OR applies_to_provider_class = ${providerClass})`,
      );
    }
    const result = await sql<Record<string, unknown>>`
      SELECT ${REQUIREMENT_COLUMNS}
      FROM document_requirements
      WHERE ${sql.join(conditions, sql` AND `)}
      ORDER BY document_type ASC
    `.execute(db);
    return result.rows.map(toRequirement);
  }

  async findRequirementById(db: Executor, id: string): Promise<RequirementRecord | null> {
    const result = await sql<Record<string, unknown>>`
      SELECT ${REQUIREMENT_COLUMNS}
      FROM document_requirements
      WHERE id = ${id}
    `.execute(db);
    const first = result.rows[0];
    return first === undefined ? null : toRequirement(first);
  }

  async insertRequirement(db: Executor, requirement: NewRequirement): Promise<RequirementRecord> {
    return db
      .insertInto("document_requirements")
      .values({
        document_type: requirement.documentType,
        is_required: requirement.isRequired,
        applies_to_provider_class: requirement.appliesToProviderClass,
        requires_expiry: requirement.requiresExpiry,
        review_status: requirement.reviewStatus,
        description_ar: requirement.descriptionAr,
        description_fr: requirement.descriptionFr,
        created_by: requirement.createdBy,
      })
      .returningAll()
      .executeTakeFirstOrThrow()
      .then(toRequirement);
  }

  async updateRequirement(
    db: Executor,
    id: string,
    update: RequirementUpdate,
  ): Promise<RequirementRecord | null> {
    // Only the fields the caller actually sent are written: an update that rewrote every column
    // would silently change what an administrator did not ask to change.
    const values: Record<string, unknown> = {};
    if (update.isActive !== undefined) values["is_active"] = update.isActive;
    if (update.isRequired !== undefined) values["is_required"] = update.isRequired;
    if (update.appliesToProviderClass !== undefined) {
      values["applies_to_provider_class"] = update.appliesToProviderClass;
    }
    if (update.requiresExpiry !== undefined) values["requires_expiry"] = update.requiresExpiry;
    if (update.reviewStatus !== undefined) values["review_status"] = update.reviewStatus;
    if (update.descriptionAr !== undefined) values["description_ar"] = update.descriptionAr;
    if (update.descriptionFr !== undefined) values["description_fr"] = update.descriptionFr;
    if (Object.keys(values).length === 0) {
      return this.findRequirementById(db, id);
    }
    return db
      .updateTable("document_requirements")
      .set({ ...values, updated_at: new Date() })
      .where("id", "=", id)
      .returningAll()
      .executeTakeFirst()
      .then((row) => (row === undefined ? null : toRequirement(row)));
  }

  async findProviderById(db: Executor, id: string): Promise<ProviderRecord | null> {
    const result = await sql<Record<string, unknown>>`
      SELECT id, user_id, provider_class, legal_name, status, accepted_terms_at, is_online
      FROM providers
      WHERE id = ${id}
    `.execute(db);
    const first = result.rows[0];
    if (first === undefined) return null;
    return {
      id: String(first["id"]),
      userId: String(first["user_id"]),
      providerClass: String(first["provider_class"]) as ProviderClass,
      legalName: String(first["legal_name"]),
      status: String(first["status"]) as ProviderRecord["status"],
      acceptedTermsAt:
        first["accepted_terms_at"] === null ? null : new Date(String(first["accepted_terms_at"])),
      isOnline: first["is_online"] === true,
    };
  }

  async findProviderByUserId(db: Executor, userId: string): Promise<ProviderRecord | null> {
    const result = await sql<Record<string, unknown>>`
      SELECT id, user_id, provider_class, legal_name, status, accepted_terms_at, is_online
      FROM providers
      WHERE user_id = ${userId}
    `.execute(db);
    const first = result.rows[0];
    if (first === undefined) return null;
    return {
      id: String(first["id"]),
      userId: String(first["user_id"]),
      providerClass: String(first["provider_class"]) as ProviderClass,
      legalName: String(first["legal_name"]),
      status: String(first["status"]) as ProviderRecord["status"],
      acceptedTermsAt:
        first["accepted_terms_at"] === null ? null : new Date(String(first["accepted_terms_at"])),
      isOnline: first["is_online"] === true,
    };
  }

  async insertDocument(
    db: Executor,
    document: NewProviderDocument,
  ): Promise<ProviderDocumentRecord> {
    return db
      .insertInto("provider_documents")
      .values({
        provider_id: document.providerId,
        requirement_id: document.requirementId,
        storage_key: document.storageKey,
        expires_at: document.expiresAt,
      })
      .returningAll()
      .executeTakeFirstOrThrow()
      .then(toDocument);
  }

  async findDocumentById(db: Executor, id: string): Promise<ProviderDocumentRecord | null> {
    const result = await sql<Record<string, unknown>>`
      SELECT id, provider_id, requirement_id, storage_key, status, rejection_reason,
             expires_at, reviewed_by, reviewed_at, created_at
      FROM provider_documents
      WHERE id = ${id}
    `.execute(db);
    const first = result.rows[0];
    return first === undefined ? null : toDocument(first);
  }

  async listLatestDocuments(
    db: Executor,
    providerId: string,
  ): Promise<readonly ProviderDocumentRecord[]> {
    // DISTINCT ON keeps the newest row per requirement in ONE statement, which is what makes
    // `verificationStatus` a single query rather than N.
    const result = await sql<Record<string, unknown>>`
      SELECT DISTINCT ON (requirement_id)
             id, provider_id, requirement_id, storage_key, status, rejection_reason,
             expires_at, reviewed_by, reviewed_at, created_at
      FROM provider_documents
      WHERE provider_id = ${providerId}
      ORDER BY requirement_id, created_at DESC, id DESC
    `.execute(db);
    return result.rows.map(toDocument);
  }

  async reviewDocument(
    db: Executor,
    id: string,
    update: DocumentReviewUpdate,
  ): Promise<ProviderDocumentRecord | null> {
    // The conditional UPDATE: two administrators reviewing at once produce one change and one null.
    const result = await sql<Record<string, unknown>>`
      UPDATE provider_documents
      SET status = ${update.status},
          rejection_reason = ${update.rejectionReason},
          reviewed_by = ${update.reviewedBy},
          reviewed_at = ${update.reviewedAt}
      WHERE id = ${id} AND status = 'PENDING'
      RETURNING id, provider_id, requirement_id, storage_key, status, rejection_reason,
                expires_at, reviewed_by, reviewed_at, created_at
    `.execute(db);
    const first = result.rows[0];
    return first === undefined ? null : toDocument(first);
  }
}
