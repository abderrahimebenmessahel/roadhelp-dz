/**
 * The directory's store, against PostgreSQL + PostGIS (ADR-0003).
 *
 * The three queries this file exists to get right:
 *
 *  1. **Duplicate detection is one query** (`findDuplicates`): the normalised-name match and the
 *     spatial match run in the same statement, against the GiST index on `location` and the
 *     expression index on `normalise_directory_name(name)` — both created by migration 004. Nothing
 *     here haversines over a table scan, and the normalisation rule is the database function, so the
 *     stored value, the index and the lookup parameter can never disagree.
 *  2. **Search is a bounded `ST_DWithin`** over APPROVED rows only, ordered by `ST_Distance`.
 *  3. **Moderation is a conditional UPDATE**: only a row still in the expected status moves, so a
 *     double approval is a 409 rather than a silent double write.
 *
 * Coordinates in, coordinates out: points are written as `ST_SetSRID(ST_MakePoint(lng, lat), 4326)`
 * (PostGIS takes lng first — a bug here would mirror every map in the country) and read back through
 * `ST_Y`/`ST_X` on a geometry cast, which is metres-accurate on the 4326 spheroid.
 */

import { Injectable } from "@nestjs/common";
import { sql, type Kysely } from "kysely";
import type { Database } from "../db/database.js";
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

/** How many duplicate candidates to surface to the moderator. */
const MAX_DUPLICATE_CANDIDATES = 10;

/** The columns every directory read returns, plus the point split into lat/lng. */
const ENTRY_COLUMNS = sql`
  id, type, name, phone_e164, address, wilaya, status, added_by, source,
  duplicate_of_id, verified_by, verified_at, created_at,
  ST_Y(location::geometry) AS lat,
  ST_X(location::geometry) AS lng
`;

/** `ST_SetSRID(ST_MakePoint(lng, lat), 4326)` — PostGIS takes longitude first. */
function pointExpression(location: { readonly lat: number; readonly lng: number }) {
  return sql`ST_SetSRID(ST_MakePoint(${location.lng}, ${location.lat}), 4326)`;
}

/**
 * Convert a raw row into the record the service sees.
 *
 * `sql<T>` is an assertion by the caller, so this is the one place where a column rename in the
 * database would otherwise become a silently-undefined field at runtime. Typing the row narrows what
 * is accepted, and the integration tests run these exact statements against the real schema.
 */
function toEntryRecord(row: Record<string, unknown>): DirectoryEntryRecord {
  return {
    id: String(row["id"]),
    type: row["type"] as DirectoryEntryRecord["type"],
    name: String(row["name"]),
    phoneE164: String(row["phone_e164"]),
    location: { lat: Number(row["lat"]), lng: Number(row["lng"]) },
    address: row["address"] === null ? null : String(row["address"]),
    wilaya: String(row["wilaya"]),
    status: row["status"] as DirectoryEntryRecord["status"],
    addedBy: row["added_by"] === null ? null : String(row["added_by"]),
    source: row["source"] as DirectoryEntryRecord["source"],
    duplicateOfId: row["duplicate_of_id"] === null ? null : String(row["duplicate_of_id"]),
    verifiedBy: row["verified_by"] === null ? null : String(row["verified_by"]),
    verifiedAt: row["verified_at"] === null ? null : new Date(String(row["verified_at"])),
    createdAt: new Date(String(row["created_at"])),
  };
}

@Injectable()
export class PostgresDirectoryStore implements DirectoryStore {
  constructor(private readonly db: Kysely<Database>) {}

  async insertEntry(db: Kysely<Database>, entry: NewDirectoryEntry): Promise<DirectoryEntryRecord> {
    return db
      .insertInto("directory_entries")
      .values({
        type: entry.type,
        name: entry.name,
        phone_e164: entry.phoneE164,
        location: sql`${pointExpression(entry.location)}::geography`,
        address: entry.address,
        wilaya: entry.wilaya,
        status: entry.status,
        added_by: entry.addedBy,
        source: entry.source,
        duplicate_of_id: entry.duplicateOfId,
        verified_by: entry.verifiedBy,
        verified_at: entry.verifiedAt,
      })
      .returningAll()
      .executeTakeFirstOrThrow()
      .then(toEntryRecord);
  }

  async findDuplicates(
    db: Kysely<Database>,
    criteria: DuplicateCriteria,
  ): Promise<readonly DirectoryEntryRecord[]> {
    // A REJECTED row is not a duplicate candidate: it was already judged, and flagging against it
    // would hand the moderator a row the platform has already refused.
    const result = await sql<Record<string, unknown>>`
      SELECT ${ENTRY_COLUMNS}
      FROM directory_entries
      WHERE type = ${criteria.type}
        AND status <> 'REJECTED'
        AND (
          -- Two rules, and BOTH are scoped to a place (docs/API-DESIGN.md §6):
          --  (a) the same normalised name within NAME_RADIUS of the submitted point, and
          --  (b) the same type within 60 m.
          -- A same-name entry 1000 km away is a DIFFERENT business that happens to share a name —
          -- flagging it would send a moderator a comparison they cannot act on.
          ST_DWithin(location, ${pointExpression(criteria.location)}::geography, ${criteria.nameRadiusMeters})
            AND normalise_directory_name(name) = normalise_directory_name(${criteria.name})
          OR ST_DWithin(location, ${pointExpression(criteria.location)}::geography, ${criteria.radiusMeters})
        )
      ORDER BY created_at ASC
      LIMIT ${MAX_DUPLICATE_CANDIDATES}
    `.execute(db);
    return result.rows.map(toEntryRecord);
  }

  async searchApproved(
    db: Kysely<Database>,
    criteria: ApprovedSearchCriteria,
  ): Promise<readonly DirectorySearchHit[]> {
    // Approved only (docs/API-DESIGN.md §6): a pending entry is invisible to anyone but its author
    // and an administrator, so it is not in this result set at all.
    const conditions = [sql`status = 'APPROVED'`];
    if (criteria.type !== undefined) conditions.push(sql`type = ${criteria.type}`);
    if (criteria.wilaya !== undefined) conditions.push(sql`wilaya = ${criteria.wilaya}`);
    if (criteria.near !== undefined && criteria.radiusMeters !== undefined) {
      conditions.push(
        sql`ST_DWithin(location, ${pointExpression(criteria.near)}::geography, ${criteria.radiusMeters})`,
      );
    }

    // With a centre, order by distance and report it; without one, newest first and a null distance.
    const usesDistance = criteria.near !== undefined;
    const distanceColumn = usesDistance
      ? sql`, ST_Distance(location, ${pointExpression(criteria.near)}::geography) AS distance_m`
      : sql`, NULL::double precision AS distance_m`;

    const result = await sql<Record<string, unknown>>`
      SELECT ${ENTRY_COLUMNS} ${distanceColumn}
      FROM directory_entries
      WHERE ${sql.join(conditions, sql` AND `)}
      ORDER BY ${usesDistance ? sql`distance_m ASC` : sql`created_at DESC`}
      LIMIT ${criteria.limit}
    `.execute(db);

    return result.rows.map((row) => ({
      ...toEntryRecord(row),
      distanceMeters: row["distance_m"] === null ? null : Number(row["distance_m"]),
    }));
  }

  async findById(db: Kysely<Database>, id: string): Promise<DirectoryEntryRecord | null> {
    const result = await sql<Record<string, unknown>>`
      SELECT ${ENTRY_COLUMNS}
      FROM directory_entries
      WHERE id = ${id}
    `.execute(db);
    const first = result.rows[0];
    return first === undefined ? null : toEntryRecord(first);
  }

  async listPending(db: Kysely<Database>, limit: number): Promise<readonly DirectoryEntryRecord[]> {
    const result = await sql<Record<string, unknown>>`
      SELECT ${ENTRY_COLUMNS}
      FROM directory_entries
      WHERE status = 'PENDING'
      ORDER BY created_at ASC
      LIMIT ${limit}
    `.execute(db);
    return result.rows.map(toEntryRecord);
  }

  async updateStatus(
    db: Kysely<Database>,
    id: string,
    expectedStatus: DirectoryEntryRecord["status"],
    update: ModerationUpdate,
  ): Promise<DirectoryEntryRecord | null> {
    // The conditional UPDATE is the concurrency control (ADR-0015's mechanism, applied to moderation):
    // two administrators deciding at once produce one change and one "nothing to update", never two.
    const fromStates = sql.lit(expectedStatus);
    const result = await sql<Record<string, unknown>>`
      UPDATE directory_entries
      SET status = ${update.status},
          duplicate_of_id = ${update.duplicateOfId},
          verified_by = ${update.verifiedBy},
          verified_at = ${update.verifiedAt},
          updated_at = ${update.verifiedAt}
      WHERE id = ${id} AND status IN (${fromStates})
      RETURNING ${ENTRY_COLUMNS}
    `.execute(db);
    const first = result.rows[0];
    return first === undefined ? null : toEntryRecord(first);
  }

  async insertReport(
    db: Kysely<Database>,
    report: NewDirectoryReport,
  ): Promise<DirectoryReportRecord> {
    return db
      .insertInto("directory_reports")
      .values({
        entry_id: report.entryId,
        reporter_id: report.reporterId,
        reason: report.reason,
        description: report.description,
      })
      .returningAll()
      .executeTakeFirstOrThrow()
      .then((row) => ({
        id: row.id,
        entryId: row.entry_id,
        reason: row.reason,
        description: row.description,
        status: row.status,
        createdAt: row.created_at,
      }));
  }
}
