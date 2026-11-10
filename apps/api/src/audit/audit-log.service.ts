/**
 * The audit log writer (docs/DATA-MODEL.md §10, docs/SECURITY.md §3 R — Repudiation).
 *
 * The table itself is owned by migration 005 and is append-only in the DATABASE: a trigger refuses
 * UPDATE and DELETE, and the retention job has no path to it (docs/DATA-MODEL.md §11). This class is
 * therefore deliberately the opposite of rich: it has exactly one method, no update, no delete and
 * no read. An audit trail that can be modified by application code is not an audit trail.
 *
 * Every mutating request in the directory and providers modules writes a row here — including the
 * ones that fail, where the row records what the attempt tried to change.
 */

import { Inject, Injectable } from "@nestjs/common";
import type { UserRole } from "@roadhelp/shared";
import type { Kysely } from "kysely";
import { DATABASE, type Database } from "../db/database.js";

/** Who performed an action, as far as the server can prove it. */
export interface Caller {
  readonly userId: string;
  readonly role: UserRole;
  /** The client IP, when the transport provided one (RFC 7807 requests carry it for the log only). */
  // `| undefined` is required by exactOptionalPropertyTypes: a caller that carries no IP (a test, or
  // a transport that hides it) is a real case, not an error.
  readonly ip?: string | null | undefined;
  readonly userAgent?: string | null | undefined;
}

/** One audit row. `before`/`after` are whatever the entity looked like, so the table stays generic. */
export interface AuditEntry {
  readonly action: string;
  readonly entityType: string;
  readonly entityId: string;
  readonly actorId?: string | null;
  readonly actorRole?: UserRole | null;
  readonly before?: unknown;
  readonly after?: unknown;
  // `| undefined` is required by exactOptionalPropertyTypes: a caller that carries no IP (a test, or
  // a transport that hides it) is a real case, not an error.
  readonly ip?: string | null | undefined;
  readonly userAgent?: string | null | undefined;
}

/** The stable action names, so a query for "every document review" is a query, not a LIKE. */
export const AuditAction = {
  directoryEntryCreated: "directory_entry.created",
  directoryEntryApproved: "directory_entry.approved",
  directoryEntryRejected: "directory_entry.rejected",
  directoryEntryMarkedDuplicate: "directory_entry.marked_duplicate",
  directoryEntryReported: "directory_entry.reported",
  documentRequirementCreated: "document_requirement.created",
  documentRequirementUpdated: "document_requirement.updated",
  documentRequirementDeactivated: "document_requirement.deactivated",
  providerDocumentSubmitted: "provider_document.submitted",
  providerDocumentReviewed: "provider_document.reviewed",
} as const;

/**
 * The append-only port the rest of the application writes to.
 *
 * An interface with one method on purpose: an audit trail has no update and no delete, so a port with
 * more surface would be a port that can be misused. `AuditLogService` is its only implementation; a
 * unit test substitutes a recorder.
 */
export interface AuditLogger {
  record(entry: AuditEntry, executor?: Kysely<Database>): Promise<void>;
}

@Injectable()
export class AuditLogService implements AuditLogger {
  constructor(@Inject(DATABASE) private readonly db: Kysely<Database>) {}

  /**
   * Append one row. Never throws for a business reason: a failure to record the trail is a failure
   * the caller must see, so the caller's transaction rolls back with it.
   */
  async record(entry: AuditEntry, executor?: Kysely<Database>): Promise<void> {
    const db = executor ?? this.db;
    await db
      .insertInto("audit_log")
      .values({
        actor_id: entry.actorId ?? null,
        actor_role: entry.actorRole ?? null,
        action: entry.action,
        entity_type: entry.entityType,
        entity_id: entry.entityId,
        before: entry.before === undefined ? null : entry.before,
        after: entry.after === undefined ? null : entry.after,
        ip: entry.ip ?? null,
        user_agent: entry.userAgent ?? null,
      })
      .execute();
  }
}
