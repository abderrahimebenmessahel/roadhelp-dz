/**
 * The audit log writer (docs/DATA-MODEL.md §10, docs/SECURITY.md §3 R — Repudiation).
 *
 * The table itself is owned by migration 005 and is append-only in the DATABASE: a trigger refuses
 * UPDATE and DELETE, and the retention job has no path to it (docs/DATA-MODEL.md §11). This class is
 * therefore deliberately the opposite of rich: append-only writes, no update, no delete and no read.
 * `record` takes a Kysely executor; `recordUsing` takes a node-postgres client so a raw-SQL
 * transaction (the Phase 5 admin decisions) commits the change and its audit row together.
 *
 * Successful mutations write a row here. A REJECTED action (an authorization refusal) does not write
 * an audit row: nothing changed, and the refusal itself is in the request log. An audit trail that
 * can be modified by application code is not an audit trail.
 */

import { Inject, Injectable } from "@nestjs/common";
import type { UserRole } from "@roadhelp/shared";
import type { Kysely } from "kysely";
import type { PoolClient } from "pg";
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
  providerDocumentDownloadUrlIssued: "provider_document.download_url_issued",
  // Phase 5, trust and safety. The names are stable so an auditor's query is a query, not a LIKE.
  providerStatusChanged: "provider.status_changed",
  tariffVersionCreated: "tariff.version_created",
  proposalRangeUpdated: "proposal_range.updated",
  requestDisputed: "request.disputed",
  requestResolved: "request.resolved",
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

  /**
   * Append one row inside a node-postgres transaction.
   *
   * WHY THIS EXISTS: the Phase 5 admin actions are raw-SQL transactions that must commit the business
   * change and its audit row together — a suspension that committed without its audit row is the
   * exact gap the trail exists to close. `record` takes a Kysely executor; a `pg.PoolClient` is not
   * one, and opening a second connection to write the audit row would put it outside the
   * transaction. The columns are the same table and the same contract; this is a second adapter for
   * the same append-only port, not a second audit trail.
   */
  async recordUsing(client: PoolClient, entry: AuditEntry): Promise<void> {
    await client.query(
      `INSERT INTO audit_log
         (actor_id, actor_role, action, entity_type, entity_id, before, after, ip, user_agent)
       VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7::jsonb, $8, $9)`,
      [
        entry.actorId ?? null,
        entry.actorRole ?? null,
        entry.action,
        entry.entityType,
        entry.entityId,
        // `null` and `undefined` are both a MISSING side. JSON.stringify(null) is the JSONB value
        // `null`, not SQL NULL, so writing it would make `WHERE before IS NULL` miss the row.
        entry.before === undefined || entry.before === null ? null : JSON.stringify(entry.before),
        entry.after === undefined || entry.after === null ? null : JSON.stringify(entry.after),
        entry.ip ?? null,
        entry.userAgent ?? null,
      ],
    );
  }
}
