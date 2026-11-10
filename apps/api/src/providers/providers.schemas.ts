/**
 * The provider module's boundary schemas (Zod).
 *
 * Two rules exist because of `docs/ASSUMPTIONS.md`: provider document types are ADMIN-CONFIGURABLE
 * data, not an enum, so `documentType` is a free-text string with an upper-snake-case shape rather
 * than a fixed list — a lawyer's answer adds a row, and this schema does not have to change. And a
 * review that rejects is incomplete without a reason (the database CHECK says so too; the boundary
 * refuses it first, so a client gets a 400 instead of a constraint violation).
 */

import { z } from "zod";
import { PROVIDER_CLASSES, ValidationError, type ProviderClass } from "@roadhelp/shared";

/** PENDING | APPROVED | REJECTED — the review states, shared by a requirement and a document. */
const REVIEW_STATUSES = ["PENDING", "APPROVED", "REJECTED"] as const;

/** The same upper-snake-case shape migration 004 enforces in `document_requirements.document_type`. */
const DOCUMENT_TYPE_SHAPE = /^[A-Z][A-Z0-9]*(_[A-Z0-9]+)*$/;

/** What a provider app may upload: documents are images or PDFs, never arbitrary content. */
const ALLOWED_CONTENT_TYPES = [
  "application/pdf",
  "image/jpeg",
  "image/png",
  "image/heic",
  "image/webp",
] as const;

const documentTypeSchema = z
  .string()
  .trim()
  .max(64)
  .regex(
    DOCUMENT_TYPE_SHAPE,
    "document type must be non-empty UPPER_SNAKE_CASE (e.g. TOWING_LICENCE)",
  );

export const createDocumentRequirementSchema = z
  .object({
    documentType: documentTypeSchema,
    isRequired: z.boolean().default(false),
    // null = applies to every provider class.
    appliesToProviderClass: z.enum(PROVIDER_CLASSES).nullish(),
    requiresExpiry: z.boolean().default(false),
    reviewStatus: z.enum(REVIEW_STATUSES).default("PENDING"),
    descriptionAr: z.string().trim().max(300).nullish(),
    descriptionFr: z.string().trim().max(300).nullish(),
  })
  .strict();

/**
 * An update is a partial by design: `PATCH` changes what it is given, and the fields an
 * administrator did not send keep their current value (the service re-reads the row to build the
 * audit entry's `before`/`after`).
 */
export const updateDocumentRequirementSchema = z
  .object({
    isRequired: z.boolean().optional(),
    appliesToProviderClass: z.enum(PROVIDER_CLASSES).nullish(),
    requiresExpiry: z.boolean().optional(),
    reviewStatus: z.enum(REVIEW_STATUSES).optional(),
    descriptionAr: z.string().trim().max(300).nullish(),
    descriptionFr: z.string().trim().max(300).nullish(),
  })
  .strict();

export const submitProviderDocumentSchema = z
  .object({
    requirementId: z.string().uuid(),
    /** The object key the pre-signed upload returned; the service checks it names this provider. */
    storageKey: z.string().trim().min(1).max(500),
    expiresAt: z.coerce.date().optional(),
  })
  .strict();

export const createDocumentUploadUrlSchema = z
  .object({
    requirementId: z.string().uuid(),
    contentType: z.enum(ALLOWED_CONTENT_TYPES),
  })
  .strict();

export const reviewProviderDocumentSchema = z
  .object({
    decision: z.enum(["APPROVED", "REJECTED"]),
    reason: z.string().trim().max(1000).optional(),
  })
  .strict()
  // A rejection with no reason cannot be appealed, explained or audited meaningfully.
  .refine((review) => review.decision !== "REJECTED" || (review.reason ?? "").length > 0, {
    message: "a REJECTED review must give a reason",
    path: ["reason"],
  });

/** `GET /v1/providers/me/verification`: the caller's own status. */
export const providerVerificationQuerySchema = z
  .object({
    providerId: z.string().uuid().optional(),
  })
  .strict();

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

export interface CreateDocumentRequirementInput {
  readonly documentType: string;
  readonly isRequired: boolean;
  readonly appliesToProviderClass: ProviderClass | null;
  readonly requiresExpiry: boolean;
  readonly reviewStatus: (typeof REVIEW_STATUSES)[number];
  readonly descriptionAr: string | null;
  readonly descriptionFr: string | null;
}

export interface UpdateDocumentRequirementInput {
  readonly isRequired?: boolean | undefined;
  readonly appliesToProviderClass?: ProviderClass | null | undefined;
  readonly requiresExpiry?: boolean | undefined;
  readonly reviewStatus?: (typeof REVIEW_STATUSES)[number] | undefined;
  readonly descriptionAr?: string | null | undefined;
  readonly descriptionFr?: string | null | undefined;
}

export interface SubmitProviderDocumentInput {
  readonly requirementId: string;
  readonly storageKey: string;
  readonly expiresAt?: Date | undefined;
}

export interface CreateDocumentUploadUrlInput {
  readonly requirementId: string;
  readonly contentType: (typeof ALLOWED_CONTENT_TYPES)[number];
}

export interface ReviewProviderDocumentInput {
  readonly decision: "APPROVED" | "REJECTED";
  readonly reason?: string | undefined;
}

export function parseCreateDocumentRequirement(raw: unknown): CreateDocumentRequirementInput {
  const parsed = createDocumentRequirementSchema.safeParse(raw);
  if (!parsed.success) reject(parsed.error);
  const value = parsed.data;
  return {
    documentType: value.documentType,
    isRequired: value.isRequired,
    appliesToProviderClass: value.appliesToProviderClass ?? null,
    requiresExpiry: value.requiresExpiry,
    reviewStatus: value.reviewStatus,
    descriptionAr: value.descriptionAr ?? null,
    descriptionFr: value.descriptionFr ?? null,
  };
}

export function parseUpdateDocumentRequirement(raw: unknown): UpdateDocumentRequirementInput {
  const parsed = updateDocumentRequirementSchema.safeParse(raw);
  if (!parsed.success) reject(parsed.error);
  const value = parsed.data;
  return {
    isRequired: value.isRequired,
    appliesToProviderClass: value.appliesToProviderClass,
    requiresExpiry: value.requiresExpiry,
    reviewStatus: value.reviewStatus,
    descriptionAr: value.descriptionAr,
    descriptionFr: value.descriptionFr,
  };
}

export function parseSubmitProviderDocument(raw: unknown): SubmitProviderDocumentInput {
  const parsed = submitProviderDocumentSchema.safeParse(raw);
  if (!parsed.success) reject(parsed.error);
  const value = parsed.data;
  return {
    requirementId: value.requirementId,
    storageKey: value.storageKey,
    expiresAt: value.expiresAt,
  };
}

export function parseCreateDocumentUploadUrl(raw: unknown): CreateDocumentUploadUrlInput {
  const parsed = createDocumentUploadUrlSchema.safeParse(raw);
  if (!parsed.success) reject(parsed.error);
  return {
    requirementId: parsed.data.requirementId,
    contentType: parsed.data.contentType,
  };
}

export function parseReviewProviderDocument(raw: unknown): ReviewProviderDocumentInput {
  const parsed = reviewProviderDocumentSchema.safeParse(raw);
  if (!parsed.success) reject(parsed.error);
  return {
    decision: parsed.data.decision,
    reason: parsed.data.reason,
  };
}
