/**
 * An in-memory `DirectoryStore` for unit tests.
 *
 * The interesting part of the fake is `findDuplicates`: it implements the SAME rule as the Postgres
 * implementation (the same normalised name within the name radius, or the same type within 60 m), so
 * a unit test of the service's decision logic is meaningful. It is a *model* of the rule, not a second
 * implementation of it — the integration tests prove the real SQL against a real PostGIS container,
 * and the fake is what lets those rules be tested without one.
 */

import { randomUUID } from "node:crypto";
import { haversineMeters } from "@roadhelp/shared";
import type { Executor } from "../db/database.js";
import type {
  ApprovedSearchCriteria,
  DirectoryEntryRecord,
  DirectoryReportRecord,
  DirectorySearchHit,
  DirectoryStore,
  DuplicateCriteria,
  ModerationUpdate,
  NewDirectoryEntry,
  NewDirectoryReport,
} from "./directory.store.js";

/** The database function `normalise_directory_name`, mirrored in TypeScript. */
export function normaliseName(raw: string): string {
  return raw
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim()
    .toLowerCase();
}

export class FakeDirectoryStore implements DirectoryStore {
  readonly entries: DirectoryEntryRecord[] = [];
  readonly reports: DirectoryReportRecord[] = [];
  /** Every `updateStatus` call, in order, so a test can assert the conditional-update contract. */
  readonly statusUpdates: {
    id: string;
    expected: DirectoryEntryRecord["status"];
    update: ModerationUpdate;
  }[] = [];

  insertEntry(_db: Executor, entry: NewDirectoryEntry): Promise<DirectoryEntryRecord> {
    const record: DirectoryEntryRecord = {
      id: randomUUID(),
      type: entry.type,
      name: entry.name,
      phoneE164: entry.phoneE164,
      location: entry.location,
      address: entry.address,
      wilaya: entry.wilaya,
      status: entry.status,
      addedBy: entry.addedBy,
      source: entry.source,
      duplicateOfId: entry.duplicateOfId,
      verifiedBy: entry.verifiedBy,
      verifiedAt: entry.verifiedAt,
      createdAt: new Date(),
    };
    this.entries.push(record);
    return Promise.resolve(record);
  }

  findDuplicates(
    _db: Executor,
    criteria: DuplicateCriteria,
  ): Promise<readonly DirectoryEntryRecord[]> {
    const normalised = normaliseName(criteria.name);
    return Promise.resolve(
      this.entries.filter((entry) => {
        if (entry.type !== criteria.type) return false;
        // A REJECTED row was already judged; it is not a duplicate candidate.
        if (entry.status === "REJECTED") return false;
        const distance = haversineMeters(entry.location, criteria.location);
        // The same rule the Postgres store implements: the name match is geographically scoped, and
        // the 60 m distance rule is independent of the name.
        if (distance <= criteria.nameRadiusMeters && normaliseName(entry.name) === normalised) {
          return true;
        }
        return distance <= criteria.radiusMeters;
      }),
    );
  }

  searchApproved(
    _db: Executor,
    criteria: ApprovedSearchCriteria,
  ): Promise<readonly DirectorySearchHit[]> {
    return Promise.resolve(
      this.entries
        .filter((entry) => entry.status === "APPROVED")
        .filter((entry) => criteria.type === undefined || entry.type === criteria.type)
        .filter((entry) => criteria.wilaya === undefined || entry.wilaya === criteria.wilaya)
        .filter((entry) => {
          if (criteria.near === undefined || criteria.radiusMeters === undefined) return true;
          return haversineMeters(entry.location, criteria.near) <= criteria.radiusMeters;
        })
        .map((entry) => ({
          ...entry,
          distanceMeters:
            criteria.near === undefined ? null : haversineMeters(entry.location, criteria.near),
        }))
        .sort((a, b) => {
          if (a.distanceMeters !== null && b.distanceMeters !== null) {
            return a.distanceMeters - b.distanceMeters;
          }
          return b.createdAt.getTime() - a.createdAt.getTime();
        })
        .slice(0, criteria.limit),
    );
  }

  findById(_db: Executor, id: string): Promise<DirectoryEntryRecord | null> {
    return Promise.resolve(this.entries.find((entry) => entry.id === id) ?? null);
  }

  listPending(_db: Executor, limit: number): Promise<readonly DirectoryEntryRecord[]> {
    return Promise.resolve(
      this.entries.filter((entry) => entry.status === "PENDING").slice(0, limit),
    );
  }

  updateStatus(
    _db: Executor,
    id: string,
    expectedStatus: DirectoryEntryRecord["status"],
    update: ModerationUpdate,
  ): Promise<DirectoryEntryRecord | null> {
    this.statusUpdates.push({ id, expected: expectedStatus, update });
    const index = this.entries.findIndex(
      (entry) => entry.id === id && entry.status === expectedStatus,
    );
    const existing = this.entries[index];
    if (index < 0 || existing === undefined) return Promise.resolve(null);
    const changed: DirectoryEntryRecord = {
      ...existing,
      status: update.status,
      duplicateOfId: update.duplicateOfId,
      verifiedBy: update.verifiedBy,
      verifiedAt: update.verifiedAt,
    };
    this.entries[index] = changed;
    return Promise.resolve(changed);
  }

  insertReport(_db: Executor, report: NewDirectoryReport): Promise<DirectoryReportRecord> {
    const record: DirectoryReportRecord = {
      id: randomUUID(),
      entryId: report.entryId,
      reason: report.reason,
      description: report.description,
      status: "OPEN",
      createdAt: new Date(),
    };
    this.reports.push(record);
    return Promise.resolve(record);
  }
}
