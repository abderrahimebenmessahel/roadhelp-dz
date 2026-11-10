/**
 * The database connection and the TypeScript shape of the tables the api writes.
 *
 * ADR-0003: Kysely for queries, node-pg-migrate for migrations. PostGIS is a first-class citizen
 * here — the spatial statements are explicit `sql` templates (Kysely still parameterises them), and
 * every other statement uses the typed query builder so a renamed column fails to compile.
 *
 * This interface is hand-written on purpose: `docs/DATA-MODEL.md` §12.5 makes `schema.ts` a
 * CI-generated file, and that generator is a Phase 1 deliverable. Until it exists, this is the one
 * place the tables are described in TypeScript, and the integration tests (which run the real
 * migrations) are what prove it has not drifted from the schema.
 *
 * Geography columns are typed `string` and are never written through the query builder: they are
 * only ever written as `ST_SetSRID(ST_MakePoint(...))` expressions and read back through
 * `ST_Y`/`ST_X`, so a plain text type is honest about never being read.
 */

import { Kysely, PostgresDialect, type Generated, type RawBuilder, type Transaction } from "kysely";
import type { ColumnType } from "kysely";
import type { UserRole } from "@roadhelp/shared";
import { Pool } from "pg";

/**
 * A PostGIS `geography` column.
 *
 * The app only ever WRITES one of these as an `ST_SetSRID(ST_MakePoint(lng, lat), 4326)` expression
 * and never reads it back (reads go through `ST_Y`/`ST_X` on a geometry cast), so the select type is
 * a plain `string` and the insert type also accepts the raw SQL expression that builds it. That is
 * the whole reason this type exists rather than `string`.
 */
export type GeographyColumn = ColumnType<string, string | RawBuilder<string>, string>;

/** The user's account status (migration 002's `user_status` enum). */
export type UserStatus = "ACTIVE" | "SUSPENDED" | "DELETED";

/** Values of packages/shared's `DIRECTORY_ENTRY_TYPES` (migration 004's enum). */
export type DirectoryEntryType = "MECHANIC" | "VULCANISATEUR" | "FUEL_STATION" | "TOW_PRO";
/** PENDING | APPROVED | REJECTED | DUPLICATE. */
export type DirectoryEntryStatus = "PENDING" | "APPROVED" | "REJECTED" | "DUPLICATE";
/** USER | PROVIDER | ADMIN | IMPORT | SEED. */
export type DirectoryEntrySource = "USER" | "PROVIDER" | "ADMIN" | "IMPORT" | "SEED";
export type DirectoryReportReason = "WRONG_DATA" | "CLOSED" | "PRICE" | "OTHER";
export type DirectoryReportStatus = "OPEN" | "ACTIONED" | "DISMISSED";

export type ProviderClass = "TOW_TRUCK" | "MOBILE_MECHANIC" | "VULCANISATEUR" | "FUEL_DELIVERY";
export type ProviderStatus = "PENDING" | "VERIFIED" | "SUSPENDED" | "BANNED";
export type ServiceType =
  | "TOW_TO_DESTINATION"
  | "JUMP_START"
  | "TYRE_CHANGE"
  | "FUEL_DELIVERY"
  | "MOBILE_MECHANIC_ON_SITE";
/** A requirement's own review status and a submitted document's review status. */
export type DocumentReviewStatus = "PENDING" | "APPROVED" | "REJECTED";

export interface UsersTable {
  id: Generated<string>;
  phone_e164: string;
  role: UserRole;
  status: UserStatus;
  display_name: string | null;
  locale: string;
  consent_given_at: Date | null;
  consent_version: string | null;
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
}

export interface DirectoryEntriesTable {
  id: Generated<string>;
  type: DirectoryEntryType;
  name: string;
  /** E.164, normalised by `@roadhelp/shared`. Never returned unmasked to a non-owner. */
  phone_e164: string;
  location: GeographyColumn;
  address: string | null;
  wilaya: string;
  status: DirectoryEntryStatus;
  added_by: string | null;
  source: DirectoryEntrySource;
  duplicate_of_id: string | null;
  verified_by: string | null;
  verified_at: Date | null;
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
}

export interface DirectoryReportsTable {
  id: Generated<string>;
  entry_id: string;
  reporter_id: string | null;
  reason: DirectoryReportReason;
  description: string | null;
  status: Generated<DirectoryReportStatus>;
  created_at: Generated<Date>;
}

export interface ProvidersTable {
  id: Generated<string>;
  user_id: string;
  provider_class: ProviderClass;
  legal_name: string;
  status: ProviderStatus;
  accepted_terms_at: Date | null;
  coverage: GeographyColumn;
  is_online: Generated<boolean>;
  last_position: GeographyColumn;
  last_position_at: Date | null;
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
}

export interface ProviderCapabilitiesTable {
  id: Generated<string>;
  provider_id: string;
  service_type: ServiceType;
  vehicle_class: string;
  created_at: Generated<Date>;
}

export interface DocumentRequirementsTable {
  id: Generated<string>;
  /** Free text, upper-snake-case: a new document type is a row, never a migration. */
  document_type: string;
  is_required: boolean;
  /** null = applies to every provider class. */
  applies_to_provider_class: ProviderClass | null;
  requires_expiry: boolean;
  review_status: Generated<DocumentReviewStatus>;
  description_ar: string | null;
  description_fr: string | null;
  is_active: Generated<boolean>;
  created_by: string | null;
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
}

export interface ProviderDocumentsTable {
  id: Generated<string>;
  provider_id: string;
  requirement_id: string;
  /** The MinIO object key. Only the key is stored, never the bytes. */
  storage_key: string;
  status: Generated<DocumentReviewStatus>;
  rejection_reason: string | null;
  expires_at: Date | null;
  reviewed_by: string | null;
  reviewed_at: Date | null;
  created_at: Generated<Date>;
}

/** Append-only, never pruned (docs/DATA-MODEL.md §10-§11; the table is owned by migration 005). */
export interface AuditLogTable {
  id: Generated<string>;
  actor_id: string | null;
  actor_role: UserRole | null;
  action: string;
  entity_type: string;
  entity_id: string;
  before: unknown;
  after: unknown;
  ip: string | null;
  user_agent: string | null;
  created_at: Generated<Date>;
}

export interface Database {
  users: UsersTable;
  directory_entries: DirectoryEntriesTable;
  directory_reports: DirectoryReportsTable;
  providers: ProvidersTable;
  provider_capabilities: ProviderCapabilitiesTable;
  document_requirements: DocumentRequirementsTable;
  provider_documents: ProviderDocumentsTable;
  audit_log: AuditLogTable;
}

/** The Nest injection token for the database. Tests override it with a testcontainer's instance. */
export const DATABASE = Symbol("DATABASE");

/**
 * Open a Kysely instance against `url`.
 *
 * The URL comes from the environment and there is no default: a missing `DATABASE_URL` is a
 * deployment error (docs/ADR/0008), and silently connecting to localhost in production is exactly
 * the kind of quiet wrongness the constitution forbids (AGENTS.md §2.2). `apps/api/src/db/cli.ts`
 * reads the same variable with the same rule.
 */
export function createDatabase(
  url: string | undefined = process.env["DATABASE_URL"],
): Kysely<Database> {
  if (url === undefined || url.length === 0) {
    throw new Error(
      "DATABASE_URL is not set. Refusing to guess which database to open (docs/ADR/0008).",
    );
  }
  const pool = new Pool({ connectionString: url });
  return new Kysely<Database>({ dialect: new PostgresDialect({ pool }) });
}

/**
 * A Kysely instance or one of its transactions: every store method accepts either, so the service can
 * run a write and its audit row in one transaction. (`Transaction` extends `Kysely`, so this is one
 * type carrying both names on purpose: it reads as "whatever can execute this query".)
 */
export type Executor = Kysely<Database> | Transaction<Database>;
