/**
 * The directory module's boundary schemas (Zod).
 *
 * AGENTS.md §2.7 and docs/API-DESIGN.md §1: every boundary validates input with a Zod schema, and
 * unknown fields are REJECTED, not stripped. `.strict()` is that rule: a client that cannot smuggle
 * an extra field past the boundary cannot, for example, smuggle its own `status` into a create.
 *
 * The schemas are strict about types and silent about nothing that changes meaning: a phone number is
 * normalised by `@roadhelp/shared` afterwards (the service does that, because normalisation can
 * fail), and a wilaya code is checked against `ALGERIA_WILAYAS` — the same list the database CHECK
 * constraint encodes, so the two cannot drift.
 */

import { z } from "zod";
import {
  ALGERIA_WILAYAS,
  DIRECTORY_ENTRY_TYPES,
  ValidationError,
  type DirectoryEntryType,
  type GeoPoint,
} from "@roadhelp/shared";

/**
 * Bounded search (docs/SECURITY.md §3, D — Denial of service): "expensive spatial queries" is a
 * listed threat, and the mitigation is a bounded radius plus a hard row cap. Both are enforced here,
 * at the boundary, so no handler has to remember them.
 */
export const DEFAULT_SEARCH_RADIUS_METERS = 8_000;
export const MAX_SEARCH_RADIUS_METERS = 50_000;
export const DEFAULT_SEARCH_LIMIT = 50;
export const MAX_SEARCH_LIMIT = 100;

const DIRECTORY_REPORT_REASONS = ["WRONG_DATA", "CLOSED", "PRICE", "OTHER"] as const;

/** One of Algeria's 58 wilaya codes (packages/shared's `ALGERIA_WILAYAS` is the source). */
function isWilayaCode(value: string): boolean {
  return Object.hasOwn(ALGERIA_WILAYAS, value);
}

const geoPointSchema = z
  .object({
    lat: z.number().finite(),
    lng: z.number().finite(),
  })
  .strict();

/**
 * The same point, for a query string.
 *
 * HTTP query values are ALWAYS strings, so a non-coercing `z.number()` rejects a perfectly valid
 * request with "Expected number, received string" — the exact regression the tariff controller's
 * `@Transform` documents. Coercion happens at the boundary and validation then checks the number,
 * which also means `near[lat]=abc` still fails as an invalid number rather than becoming NaN.
 */
const geoPointQuerySchema = z
  .object({
    lat: z.coerce.number().finite(),
    lng: z.coerce.number().finite(),
  })
  .strict();

/** `POST /v1/directory/entries` (docs/API-DESIGN.md §6). */
export const createDirectoryEntrySchema = z
  .object({
    type: z.enum(DIRECTORY_ENTRY_TYPES),
    name: z.string().trim().min(1).max(200),
    // Normalised by the service: an invalid Algerian number is a 400, never a "best guess".
    phone: z.string().trim().min(4).max(32),
    location: geoPointSchema,
    address: z.string().trim().max(300).nullish(),
    wilaya: z.string().refine(isWilayaCode, {
      message: 'wilaya must be one of Algeria\'s 58 codes (e.g. "16", "19")',
    }),
  })
  .strict();

/** `GET /v1/directory/entries?near[lat]=&near[lng]=&radius=&type=&wilaya=&limit=`. */
export const searchDirectoryEntriesSchema = z
  .object({
    type: z.enum(DIRECTORY_ENTRY_TYPES).optional(),
    near: geoPointQuerySchema.optional(),
    /** Radius in metres, named as in docs/API-DESIGN.md §6; the service field is `radiusMeters`. */
    radius: z.coerce.number().int().positive().max(MAX_SEARCH_RADIUS_METERS).optional(),
    wilaya: z
      .string()
      .refine(isWilayaCode, {
        message: 'wilaya must be one of Algeria\'s 58 codes (e.g. "16", "19")',
      })
      .optional(),
    limit: z.coerce.number().int().min(1).max(MAX_SEARCH_LIMIT).default(DEFAULT_SEARCH_LIMIT),
  })
  .strict()
  // A radius without a centre is meaningless, and silently ignoring it would hide a client bug.
  .refine((query) => query.radius === undefined || query.near !== undefined, {
    message: "radius applies only together with near[lat] and near[lng]",
    path: ["radius"],
  });

/**
 * `POST /v1/directory/entries/{id}/reports`.
 *
 * The `OTHER` refinement mirrors the database CHECK (migration 004): a report with no description
 * cannot be acted on, so it is refused at the boundary rather than becoming a constraint violation
 * from the database, which would surface as an opaque 500.
 */
export const reportDirectoryEntrySchema = z
  .object({
    reason: z.enum(DIRECTORY_REPORT_REASONS),
    description: z.string().trim().max(2000).nullish(),
  })
  .strict()
  .refine((report) => report.reason !== "OTHER" || (report.description ?? "").length > 0, {
    message: "an OTHER report must describe the problem",
    path: ["description"],
  });

/** The admin moderation queue's page size. */
export const MODERATION_QUEUE_LIMIT = 100;

/** `POST /v1/admin/directory/entries/{id}/reject`. */
export const rejectDirectoryEntrySchema = z
  .object({
    reason: z.string().trim().min(1).max(500),
  })
  .strict();

/** `POST /v1/admin/directory/entries/{id}/duplicate`. */
export const markDuplicateDirectoryEntrySchema = z
  .object({
    duplicateOfId: z.string().uuid(),
  })
  .strict();

/** The parsed, normalised create input the service consumes. */
export interface CreateDirectoryEntryInput {
  readonly type: DirectoryEntryType;
  readonly name: string;
  readonly phone: string;
  readonly location: GeoPoint;
  readonly address: string | null;
  readonly wilaya: string;
}

/** The parsed search input the service consumes. */
export interface SearchDirectoryEntriesInput {
  readonly type?: DirectoryEntryType | undefined;
  readonly near?: GeoPoint | undefined;
  readonly radiusMeters?: number | undefined;
  readonly wilaya?: string | undefined;
  readonly limit: number;
}

export interface ReportDirectoryEntryInput {
  readonly reason: (typeof DIRECTORY_REPORT_REASONS)[number];
  readonly description: string | null;
}

export type DirectoryEntryStatus = "PENDING" | "APPROVED" | "REJECTED" | "DUPLICATE";
export type DirectoryEntrySource = "USER" | "PROVIDER" | "ADMIN" | "IMPORT" | "SEED";
export type DirectoryReportReason = (typeof DIRECTORY_REPORT_REASONS)[number];
/** OPEN | ACTIONED | DISMISSED (migration 004's `directory_report_status` enum). */
export type DirectoryReportStatus = "OPEN" | "ACTIONED" | "DISMISSED";

/**
 * Parse a create body, or throw a `ValidationError` listing every problem at once.
 *
 * The error type is `@roadhelp/shared`'s `ValidationError`, whose code the problem-details filter
 * maps to 400 `invalid_input` (docs/API-DESIGN.md §1) — a boundary rejection is a client error with a
 * stable code, never a stack trace. The message lists `path: message` for each issue so a client can
 * fix all of them in one round trip instead of one per request (the same reason `buildConfig` lists
 * every environment problem at once).
 */
function reject(error: z.ZodError): never {
  const issues = error.issues.map((issue) => ({
    path: issue.path.join(".") || "<root>",
    message: issue.message,
  }));
  throw new ValidationError(
    `the request was rejected: ${issues.map((issue) => `${issue.path}: ${issue.message}`).join("; ")}`,
    { issues },
  );
}

export function parseCreateDirectoryEntry(raw: unknown): CreateDirectoryEntryInput {
  const parsed = createDirectoryEntrySchema.safeParse(raw);
  if (!parsed.success) {
    reject(parsed.error);
  }
  const value = parsed.data;
  return {
    type: value.type,
    name: value.name,
    phone: value.phone,
    location: value.location,
    address: value.address ?? null,
    wilaya: value.wilaya,
  };
}

/**
 * The search query as it arrives from Express.
 *
 * docs/API-DESIGN.md §6 documents `?near[lat]=&near[lng]=`. Express's default (extended) parser turns
 * that into a nested `near` object, which is what the schema expects; a deployment using the `simple`
 * parser — or a hand-built client — sends the literal flat keys instead. Both are accepted here,
 * before the strict schema sees them, so the documented form works either way and everything else is
 * still rejected as an unknown field.
 */
function withNestedNear(raw: unknown): unknown {
  if (typeof raw !== "object" || raw === null) return raw;
  const query = raw as Record<string, unknown>;
  if (query["near"] !== undefined) return raw;
  const lat = query["near[lat]"];
  const lng = query["near[lng]"];
  if (lat === undefined || lng === undefined) return raw;
  const { "near[lat]": _lat, "near[lng]": _lng, ...rest } = query;
  return { ...rest, near: { lat, lng } };
}

export function parseSearchDirectoryEntries(raw: unknown): SearchDirectoryEntriesInput {
  const parsed = searchDirectoryEntriesSchema.safeParse(withNestedNear(raw));
  if (!parsed.success) {
    reject(parsed.error);
  }
  const value = parsed.data;
  return {
    type: value.type,
    near: value.near,
    radiusMeters: value.radius ?? DEFAULT_SEARCH_RADIUS_METERS,
    wilaya: value.wilaya,
    limit: value.limit,
  };
}

export function parseReportDirectoryEntry(raw: unknown): ReportDirectoryEntryInput {
  const parsed = reportDirectoryEntrySchema.safeParse(raw);
  if (!parsed.success) {
    reject(parsed.error);
  }
  return {
    reason: parsed.data.reason,
    description: parsed.data.description ?? null,
  };
}

export function parseRejectDirectoryEntry(raw: unknown): { reason: string } {
  const parsed = rejectDirectoryEntrySchema.safeParse(raw);
  if (!parsed.success) {
    reject(parsed.error);
  }
  return { reason: parsed.data.reason };
}

export function parseMarkDuplicateDirectoryEntry(raw: unknown): { duplicateOfId: string } {
  const parsed = markDuplicateDirectoryEntrySchema.safeParse(raw);
  if (!parsed.success) {
    reject(parsed.error);
  }
  return { duplicateOfId: parsed.data.duplicateOfId };
}
