/**
 * The community mechanic directory service (docs/ARCHITECTURE.md §Module map, PRD §6.4).
 *
 * The rules this service owns, in the order they matter:
 *
 *  1. **Nothing is visible before an administrator approves it.** New entries are `PENDING` and only
 *     an admin decision makes them searchable (docs/API-DESIGN.md §6).
 *  2. **A phone number is personal data.** An approved entry returns a MASKED number
 *     (`maskPhoneNumber` from `@roadhelp/shared`) to everyone except an administrator and the entry's
 *     author; a pending entry returns no number at all to anyone else. Search therefore never leaks a
 *     pending entry's `phone_e164` — not masked, not partially, not at all.
 *  3. **A duplicate is flagged, never merged.** Two rows stay two rows: the newcomer is marked
 *     `DUPLICATE` with `duplicate_of_id` pointing at the row a moderator should keep, and a human
 *     decides (docs/API-DESIGN.md §6).
 *  4. **Object-level authorisation on every id** (docs/SECURITY.md §3). Visibility of a pending entry
 *     is its author's or an administrator's; every mutation is an administrator's.
 *  5. **Every write is audited** and the audit row commits with the write.
 *
 * It performs no SQL of its own: the store port is the whole database surface, and the port is what
 * the unit tests replace.
 */

import { Inject, Injectable, Logger } from "@nestjs/common";
import {
  DomainError,
  InvalidStateTransitionError,
  isValidPoint,
  maskPhoneNumber,
  normalizeAlgerianPhone,
  type Clock,
  type GeoPoint,
} from "@roadhelp/shared";
import type { Kysely } from "kysely";
import { DATABASE, type Database } from "../db/database.js";
import {
  AuditAction,
  AuditLogService,
  type AuditLogger,
  type Caller,
} from "../audit/audit-log.service.js";
import { CLOCK } from "../audit/clock.js";
import {
  DEFAULT_SEARCH_RADIUS_METERS,
  type CreateDirectoryEntryInput,
  type DirectoryEntryStatus,
  type ReportDirectoryEntryInput,
  type SearchDirectoryEntriesInput,
} from "./directory.schemas.js";
import {
  DIRECTORY_STORE,
  type DirectoryEntryRecord,
  type DirectorySearchHit,
  type DirectoryStore,
} from "./directory.store.js";

/** What a caller is allowed to see of one entry. Admin and owner see the real number. */
export interface DirectoryEntryView {
  readonly id: string;
  readonly type: DirectoryEntryRecord["type"];
  readonly name: string;
  /** Present only for an administrator or the author (see the class comment, rule 2). */
  readonly phoneE164?: string;
  /** Present for every other caller, on an approved entry. */
  readonly phoneMasked?: string;
  readonly location: GeoPoint;
  readonly address: string | null;
  readonly wilaya: string;
  readonly status: DirectoryEntryStatus;
  /** Set when a moderator decided this row is a duplicate of `duplicateOfId`. */
  readonly duplicateOfId: string | null;
  /** The administrator who decided the status, if it has been decided. */
  readonly verifiedBy?: string | null;
  /** Distance from the search centre, in metres; absent when the query had no centre. */
  readonly distanceMeters?: number;
  readonly createdAt: Date;
}

/** A created entry: what the caller may see, plus the duplicates it was flagged against. */
export interface CreatedDirectoryEntry {
  readonly entry: DirectoryEntryView;
  /** The ids an administrator should compare against. Never merged automatically. */
  readonly duplicateOfIds: readonly string[];
}

export interface DirectoryReportView {
  readonly id: string;
  readonly entryId: string;
  readonly reason: string;
  readonly description: string | null;
  readonly status: string;
  readonly createdAt: Date;
}

// Moderators moderate CONTENT; the full phone number stays an administrator's view. The distinction
// is the Phase 5 RBAC matrix (docs/SECURITY.md §3): a moderator may approve or reject an entry, but
// `toView` still masks the number for them.
const ADMIN_ROLES: readonly Caller["role"][] = ["ADMIN", "SUPER_ADMIN"];
const MODERATION_ROLES: readonly Caller["role"][] = ["ADMIN", "SUPER_ADMIN", "MODERATOR"];

/**
 * The directory entry's state machine (AGENTS.md §6: a machine with ONLY legal transitions, and an
 * illegal transition throws rather than being silently ignored).
 *
 *   PENDING   → APPROVED | REJECTED | DUPLICATE      (a fresh submission is decided)
 *   DUPLICATE → APPROVED | REJECTED | DUPLICATE      (an auto-flagged row is still the moderator's
 *                                                     to decide, including "no, really, keep mine")
 *   APPROVED  → REJECTED | DUPLICATE                 (a moderator may withdraw or re-flag what they
 *                                                     approved — approving by mistake is real)
 *   REJECTED  → (nothing)                            (a rejection is final; the author re-submits, and
 *                                                     a re-submission is a NEW row, not an edit)
 *
 * This table is the same list the database's conditional UPDATE uses as its guard, so a legal
 * transition in TypeScript and a legal transition in SQL cannot disagree.
 */
export const DIRECTORY_TRANSITIONS: Readonly<
  Record<DirectoryEntryStatus, readonly DirectoryEntryStatus[]>
> = {
  PENDING: ["APPROVED", "REJECTED", "DUPLICATE"],
  DUPLICATE: ["APPROVED", "REJECTED", "DUPLICATE"],
  APPROVED: ["REJECTED", "DUPLICATE"],
  REJECTED: [],
};

@Injectable()
export class DirectoryService {
  private readonly logger = new Logger(DirectoryService.name);

  constructor(
    @Inject(DATABASE) private readonly db: Kysely<Database>,
    @Inject(DIRECTORY_STORE) private readonly store: DirectoryStore,
    @Inject(AuditLogService) private readonly audit: AuditLogger,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  /**
   * Add an entry. It starts `PENDING`, or `DUPLICATE` when a candidate already exists.
   *
   * The duplicate check and the insert share a transaction, so the row that is flagged really was
   * there when the decision was taken.
   */
  async createEntry(
    input: CreateDirectoryEntryInput,
    caller: Caller,
  ): Promise<CreatedDirectoryEntry> {
    const phoneE164 = normalizeAlgerianPhone(input.phone);
    if (phoneE164 === null) {
      throw new DomainError(
        "invalid_input",
        `"${input.phone}" is not a valid Algerian phone number (expected +213XXXXXXXXX or 0XXXXXXXXX).`,
      );
    }
    if (!isValidPoint(input.location)) {
      throw new DomainError(
        "invalid_input",
        `location must be a valid WGS84 point, received ${JSON.stringify(input.location)}.`,
      );
    }

    const created = await this.db.transaction().execute(async (trx) => {
      const duplicates = await this.store.findDuplicates(trx, {
        type: input.type,
        name: input.name,
        location: input.location,
        radiusMeters: DUPLICATE_RADIUS_METERS,
        nameRadiusMeters: DUPLICATE_NAME_RADIUS_METERS,
      });
      const status: DirectoryEntryStatus = duplicates.length > 0 ? "DUPLICATE" : "PENDING";
      const entry = await this.store.insertEntry(trx, {
        type: input.type,
        name: input.name,
        phoneE164,
        location: input.location,
        address: input.address,
        wilaya: input.wilaya,
        status,
        addedBy: caller.userId,
        source: "USER",
        // A duplicate points at the OLDEST candidate: that is the row most likely to be what people
        // already know, so it is the one a moderator should keep. The decision stays a human's.
        duplicateOfId: duplicates[0]?.id ?? null,
        verifiedBy: null,
        verifiedAt: null,
      });
      await this.audit.record(
        {
          action: AuditAction.directoryEntryCreated,
          entityType: "directory_entry",
          entityId: entry.id,
          actorId: caller.userId,
          actorRole: caller.role,
          ip: caller.ip,
          userAgent: caller.userAgent,
          before: null,
          after: { ...entry, phoneE164: undefined },
        },
        trx,
      );
      return { entry, duplicates };
    });

    this.logger.debug(
      `directory entry ${created.entry.id} (${created.entry.type}) ${created.entry.status}` +
        (created.duplicates.length > 0
          ? `, ${String(created.duplicates.length)} duplicate candidate(s)`
          : ""),
    );

    return {
      entry: this.toView(created.entry, caller),
      duplicateOfIds: created.duplicates.map((duplicate) => duplicate.id),
    };
  }

  /**
   * Search the approved entries.
   *
   * A spatial query, always: `ST_DWithin` over a GiST index with a bounded radius (never haversine
   * over a table scan, docs/SECURITY.md §3). Without `near` it is a wilaya/type listing, newest
   * first, still capped.
   */
  async search(
    query: SearchDirectoryEntriesInput,
    caller: Caller | null,
  ): Promise<readonly DirectoryEntryView[]> {
    const hits = await this.store.searchApproved(this.db, {
      type: query.type,
      near: query.near,
      // A radius without a centre was rejected at the boundary; this default only applies to a
      // centre given without one (docs/API-DESIGN.md §6's worked example uses 8000 m).
      radiusMeters:
        query.near === undefined ? undefined : (query.radiusMeters ?? DEFAULT_SEARCH_RADIUS_METERS),
      wilaya: query.wilaya,
      limit: query.limit,
    });
    return hits.map((hit) => this.toView(hit, caller));
  }

  /**
   * Read one entry.
   *
   * An approved entry is public. A pending one is visible to its author and to administrators only —
   * for anyone else it does not exist, which is a `not_found` rather than a `forbidden`: the whole
   * point of the moderation queue is that unapproved submissions are not public knowledge.
   */
  async findById(entryId: string, caller: Caller | null): Promise<DirectoryEntryView> {
    const entry = await this.store.findById(this.db, entryId);
    if (entry === null) {
      throw new DomainError("not_found", `no directory entry with id ${entryId}`);
    }
    if (!this.isVisibleTo(entry, caller)) {
      throw new DomainError("not_found", `no directory entry with id ${entryId}`);
    }
    return this.toView(entry, caller);
  }

  /**
   * Report an entry as wrong, closed or mispriced.
   *
   * Any authenticated caller may report, including the entry's own author: a crowd-sourced directory
   * that could not be corrected by the person who created the entry could not be corrected at all.
   */
  async reportEntry(
    entryId: string,
    input: ReportDirectoryEntryInput,
    caller: Caller,
  ): Promise<DirectoryReportView> {
    const entry = await this.store.findById(this.db, entryId);
    if (entry === null) {
      throw new DomainError("not_found", `no directory entry with id ${entryId}`);
    }

    const report = await this.db.transaction().execute(async (trx) => {
      const created = await this.store.insertReport(trx, {
        entryId,
        reporterId: caller.userId,
        reason: input.reason,
        description: input.description,
      });
      await this.audit.record(
        {
          action: AuditAction.directoryEntryReported,
          entityType: "directory_entry",
          entityId: entryId,
          actorId: caller.userId,
          actorRole: caller.role,
          ip: caller.ip,
          userAgent: caller.userAgent,
          before: null,
          after: { reportId: created.id, reason: created.reason, entryStatus: entry.status },
        },
        trx,
      );
      return created;
    });

    return {
      id: report.id,
      entryId,
      reason: report.reason,
      description: report.description,
      status: report.status,
      createdAt: report.createdAt,
    };
  }

  /** The moderation queue. Administrators only: this returns unmasked phone numbers. */
  async listPendingForModeration(
    caller: Caller,
    limit: number,
  ): Promise<readonly DirectoryEntryView[]> {
    this.assertCanModerate(caller);
    const entries = await this.store.listPending(this.db, limit);
    return entries.map((entry) => this.toView(entry, caller));
  }

  /** Approve an entry, making it searchable. Administrator only, and audited. */
  async approve(entryId: string, caller: Caller): Promise<DirectoryEntryView> {
    this.assertCanModerate(caller);
    return this.decide(
      entryId,
      caller,
      {
        status: "APPROVED",
        duplicateOfId: null,
      },
      AuditAction.directoryEntryApproved,
    );
  }

  /** Reject an entry with a mandatory reason. Administrator only, and audited. */
  async reject(entryId: string, reason: string, caller: Caller): Promise<DirectoryEntryView> {
    this.assertCanModerate(caller);
    return this.decide(
      entryId,
      caller,
      {
        status: "REJECTED",
        duplicateOfId: null,
        reason,
      },
      AuditAction.directoryEntryRejected,
    );
  }

  /**
   * Mark an entry as a duplicate of another one.
   *
   * The entry stays in the database and stays visible to its author and to administrators: marking is
   * a moderation decision about which row is canonical, never a deletion and never a merge.
   */
  async markDuplicate(
    entryId: string,
    duplicateOfId: string,
    caller: Caller,
  ): Promise<DirectoryEntryView> {
    this.assertCanModerate(caller);
    if (entryId === duplicateOfId) {
      throw new DomainError(
        "invalid_input",
        "an entry cannot be a duplicate of itself; pick the row that should be kept",
      );
    }
    const target = await this.store.findById(this.db, duplicateOfId);
    if (target === null) {
      throw new DomainError(
        "not_found",
        `no directory entry with id ${duplicateOfId} to mark as the original`,
      );
    }
    return this.decide(
      entryId,
      caller,
      {
        status: "DUPLICATE",
        duplicateOfId,
      },
      AuditAction.directoryEntryMarkedDuplicate,
    );
  }

  /**
   * One moderation decision.
   *
   * The order is deliberate and is the object-level authorization the constitution asks for: read the
   * row first (so a decision on a missing entry is a `not_found`, not a guess), authorise the caller
   * (already done by the caller of this method), then check the transition — an illegal transition
   * throws `invalid_state_transition` — and finally apply it with a conditional UPDATE, so a
   * concurrent decision on the same entry becomes a `conflict` rather than a silent overwrite.
   */
  private async decide(
    entryId: string,
    caller: Caller,
    decision: {
      status: DirectoryEntryStatus;
      duplicateOfId: string | null;
      reason?: string;
    },
    action: string,
  ): Promise<DirectoryEntryView> {
    const existing = await this.store.findById(this.db, entryId);
    if (existing === null) {
      throw new DomainError("not_found", `no directory entry with id ${entryId}`);
    }

    const legalTargets = DIRECTORY_TRANSITIONS[existing.status];
    if (!legalTargets.includes(decision.status)) {
      throw new InvalidStateTransitionError(
        `a ${existing.status} directory entry cannot become ${decision.status}`,
        existing.status,
        decision.status,
        legalTargets,
      );
    }

    const verifiedAt = this.clock.now();
    const updated = await this.db.transaction().execute(async (trx) => {
      const changed = await this.store.updateStatus(trx, entryId, existing.status, {
        status: decision.status,
        verifiedBy: caller.userId,
        duplicateOfId: decision.duplicateOfId,
        verifiedAt,
      });
      if (changed === null) return null;
      await this.audit.record(
        {
          action,
          entityType: "directory_entry",
          entityId: entryId,
          actorId: caller.userId,
          actorRole: caller.role,
          ip: caller.ip,
          userAgent: caller.userAgent,
          before: { status: existing.status, duplicateOfId: existing.duplicateOfId },
          after: {
            status: changed.status,
            duplicateOfId: changed.duplicateOfId,
            reason: decision.reason,
            verifiedAt: verifiedAt.toISOString(),
          },
        },
        trx,
      );
      return changed;
    });

    if (updated === null) {
      throw new DomainError(
        "conflict",
        `directory entry ${entryId} changed while it was being decided; reload it and try again`,
      );
    }
    return this.toView(updated, caller);
  }

  /**
   * Who may see an entry's details.
   *
   * Approved entries are public. A pending, rejected or duplicate row is its author's and an
   * administrator's only — the moderation queue is not a public list.
   */
  private isVisibleTo(entry: DirectoryEntryRecord, caller: Caller | null): boolean {
    if (entry.status === "APPROVED") return true;
    if (caller === null) return false;
    // A moderator needs the pending entry's detail to moderate it; a plain user does not.
    return MODERATION_ROLES.includes(caller.role) || entry.addedBy === caller.userId;
  }

  /**
   * Object-level authorisation for a mutation (docs/SECURITY.md §3, E — Elevation of privilege).
   *
   * Every mutator here is a moderation act, and an author approving their own submission would be an
   * elevation of privilege dressed up as a convenience, so the author clause of "author or admin"
   * does not grant moderation rights: an author's own rights over their entry are read rights. A
   * non-administrator gets `403`, never `404`, for two reasons. First, the identifier is not a
   * secret — an approved entry and its id are public in every search result — so a 404 would be
   * theatre that discloses nothing. Second, `403` is the honest answer: the resource exists and this
   * caller may not change it, which is also the signal an admin UI needs to show "administrators
   * only" rather than "entry not found".
   */
  private assertCanModerate(caller: Caller): void {
    if (!MODERATION_ROLES.includes(caller.role)) {
      throw new DomainError(
        "forbidden",
        "directory moderation is limited to staff accounts; this request was recorded",
      );
    }
  }

  private isAdmin(caller: Caller): boolean {
    return ADMIN_ROLES.includes(caller.role);
  }

  /**
   * The phone-number rule (docs/SECURITY.md §1 and §3, I — Information disclosure).
   *
   * An administrator and the author see the number in full. Everyone else sees a masked number, and
   * only for an approved entry: a pending entry's number is not shown to anyone else at all, because
   * a number that has not been approved is not public data yet.
   */
  private toView(
    record: DirectoryEntryRecord | DirectorySearchHit,
    caller: Caller | null,
  ): DirectoryEntryView {
    const isPrivileged =
      caller !== null && (this.isAdmin(caller) || record.addedBy === caller.userId);
    const distance = "distanceMeters" in record ? record.distanceMeters : undefined;
    const view: DirectoryEntryView = {
      id: record.id,
      type: record.type,
      name: record.name,
      location: record.location,
      address: record.address,
      wilaya: record.wilaya,
      status: record.status,
      duplicateOfId: record.duplicateOfId,
      createdAt: record.createdAt,
    };
    const isStaff = caller !== null && MODERATION_ROLES.includes(caller.role);
    return {
      ...view,
      ...(distance === null ? {} : distance === undefined ? {} : { distanceMeters: distance }),
      // The reviewer's user id is an internal identifier with no use in a public result; it is
      // returned to staff only (AGENTS.md §2.8, docs/SECURITY.md §3).
      ...(isStaff ? { verifiedBy: record.verifiedBy } : {}),
      ...(isPrivileged ? { phoneE164: record.phoneE164 } : {}),
      ...(!isPrivileged && (isStaff || record.status === "APPROVED")
        ? { phoneMasked: maskPhoneNumber(record.phoneE164) }
        : {}),
    };
  }
}

/** How close two entries of the same type must be to be the same address (docs/API-DESIGN.md §6). */
export const DUPLICATE_RADIUS_METERS = 60;

/**
 * How far a NAME match reaches.
 *
 * The name rule exists to catch the same shop submitted twice with different spellings, which is a
 * same-town event. Bounding it at 25 km — the launch region's own margin (docs/ASSUMPTIONS.md A26) —
 * keeps "Garage Al Baraka, Sétif" and "Garage Al Baraka, Tamanrasset" from being flagged as one
 * place, which would send a moderator a comparison that cannot be acted on. A distance-based
 * duplicate is still caught by {@link DUPLICATE_RADIUS_METERS} regardless of the name.
 */
export const DUPLICATE_NAME_RADIUS_METERS = 25_000;
