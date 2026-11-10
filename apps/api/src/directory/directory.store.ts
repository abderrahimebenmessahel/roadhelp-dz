/**
 * The directory's store port.
 *
 * ADR-0003: the spatial statements are explicit SQL in a repository class, and the class implements a
 * narrow interface so the service's rules can be tested without a database. The port is the whole
 * database surface the service is allowed to touch — a service that could run an arbitrary UPDATE
 * would be a service whose authorisation checks are advisory.
 *
 * Every method takes an executor (a Kysely instance or one of its transactions) first, so the service
 * decides what runs in a transaction. In particular, a write and its `audit_log` row commit together:
 * an audit trail with a hole in it is worse than no trail at all (docs/DATA-MODEL.md §10).
 */

import type { GeoPoint } from "@roadhelp/shared";
import type { Executor } from "../db/database.js";
import type {
  DirectoryEntrySource,
  DirectoryEntryStatus,
  DirectoryReportReason,
  DirectoryReportStatus,
} from "./directory.schemas.js";
import type { DirectoryEntryType } from "@roadhelp/shared";

/** The Nest injection token for the store, so tests can supply a fake. */
export const DIRECTORY_STORE = Symbol("DIRECTORY_STORE");

/** A directory row, already converted out of PostGIS coordinates. */
export interface DirectoryEntryRecord {
  readonly id: string;
  readonly type: DirectoryEntryType;
  readonly name: string;
  readonly phoneE164: string;
  readonly location: GeoPoint;
  readonly address: string | null;
  readonly wilaya: string;
  readonly status: DirectoryEntryStatus;
  readonly addedBy: string | null;
  readonly source: DirectoryEntrySource;
  readonly duplicateOfId: string | null;
  readonly verifiedBy: string | null;
  readonly verifiedAt: Date | null;
  readonly createdAt: Date;
}

/** A search hit: an entry plus its distance from the query's centre (null when no centre was given). */
export interface DirectorySearchHit extends DirectoryEntryRecord {
  readonly distanceMeters: number | null;
}

export interface NewDirectoryEntry {
  readonly type: DirectoryEntryType;
  readonly name: string;
  readonly phoneE164: string;
  readonly location: GeoPoint;
  readonly address: string | null;
  readonly wilaya: string;
  readonly status: DirectoryEntryStatus;
  readonly addedBy: string | null;
  readonly source: DirectoryEntrySource;
  readonly duplicateOfId: string | null;
  readonly verifiedBy: string | null;
  readonly verifiedAt: Date | null;
}

/**
 * What "the same place" means for duplicate detection (docs/API-DESIGN.md §6).
 *
 * BOTH rules are geographically scoped, because a crowd-sourced directory covers a whole country and
 * two businesses called "Garage Al Baraka" in different wilayas are two businesses:
 *
 *  - the same NORMALISED name within `nameRadiusMeters` of the submitted point (the same town or
 *    corridor), and
 *  - the same TYPE within `radiusMeters` (60 m — the same address).
 *
 * A same-name entry beyond `nameRadiusMeters` is NOT a duplicate candidate.
 */
export interface DuplicateCriteria {
  readonly type: DirectoryEntryType;
  readonly name: string;
  readonly location: GeoPoint;
  readonly radiusMeters: number;
  readonly nameRadiusMeters: number;
}

export interface ApprovedSearchCriteria {
  readonly type?: DirectoryEntryType | undefined;
  readonly near?: GeoPoint | undefined;
  readonly radiusMeters?: number | undefined;
  readonly wilaya?: string | undefined;
  readonly limit: number;
}

/**
 * A moderation decision.
 *
 * `duplicateOfId` is set only for a DUPLICATE decision and cleared for every other one — the schema's
 * CHECK constraint (a duplicate always points at another row) is enforced here, not trusted.
 * `verifiedAt` comes from the injected clock (docs/DATA-MODEL.md §1), so the same instant is written
 * to the row and to the audit entry.
 */
export interface ModerationUpdate {
  readonly status: DirectoryEntryStatus;
  readonly verifiedBy: string;
  readonly duplicateOfId: string | null;
  readonly verifiedAt: Date;
}

export interface NewDirectoryReport {
  readonly entryId: string;
  readonly reporterId: string | null;
  readonly reason: DirectoryReportReason;
  readonly description: string | null;
}

export interface DirectoryReportRecord {
  readonly id: string;
  readonly entryId: string;
  readonly reason: DirectoryReportReason;
  readonly description: string | null;
  readonly status: DirectoryReportStatus;
  readonly createdAt: Date;
}

export interface DirectoryStore {
  insertEntry(db: Executor, entry: NewDirectoryEntry): Promise<DirectoryEntryRecord>;
  findDuplicates(
    db: Executor,
    criteria: DuplicateCriteria,
  ): Promise<readonly DirectoryEntryRecord[]>;
  searchApproved(
    db: Executor,
    criteria: ApprovedSearchCriteria,
  ): Promise<readonly DirectorySearchHit[]>;
  findById(db: Executor, id: string): Promise<DirectoryEntryRecord | null>;
  listPending(db: Executor, limit: number): Promise<readonly DirectoryEntryRecord[]>;
  /**
   * Apply a moderation decision to a row that is still in `expectedStatus`, or return null.
   *
   * The `expectedStatus` is a conditional UPDATE, so two administrators deciding the same entry at the
   * same moment produce one change and one 409 — the same mechanism ADR-0015 uses for offers, and for
   * the same reason: the rule belongs in the database, not in a read-then-write race.
   */
  updateStatus(
    db: Executor,
    id: string,
    expectedStatus: DirectoryEntryStatus,
    update: ModerationUpdate,
  ): Promise<DirectoryEntryRecord | null>;
  insertReport(db: Executor, report: NewDirectoryReport): Promise<DirectoryReportRecord>;
}
