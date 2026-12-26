/**
 * The admin surface's request boundaries (docs/API-DESIGN.md §7).
 *
 * Every request body that changes a trust-and-safety decision is parsed here: an admin token is not
 * an excuse to trust a payload. Unknown fields are refused by the global pipe as well, so a client
 * cannot smuggle a status the route does not name.
 */

import { z } from "zod";

/** The statuses an administrator may SET. DRAFT/PENDING are where rows are born, not a decision. */
export const ADMIN_PROVIDER_STATUSES = ["VERIFIED", "SUSPENDED", "BANNED"] as const;
export type AdminProviderStatus = (typeof ADMIN_PROVIDER_STATUSES)[number];

/**
 * A provider decision.
 *
 * A reason is mandatory for a suspension or a ban: "why is this provider off the platform" is the
 * first question a dispute, an appeal or an auditor asks, and an empty answer is not auditable. A
 * verification has no reason to give (the documents are the reason), so it may omit one.
 */
export const ProviderStatusUpdateSchema = z
  .object({
    status: z.enum(ADMIN_PROVIDER_STATUSES),
    reason: z.string().trim().min(3).max(500).optional(),
  })
  .strict()
  .superRefine((value, context) => {
    if ((value.status === "SUSPENDED" || value.status === "BANNED") && value.reason === undefined) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["reason"],
        message: "a suspension or a ban must carry a reason",
      });
    }
  });
export type ProviderStatusUpdate = z.infer<typeof ProviderStatusUpdateSchema>;

/** The queue's filters. Status defaults to PENDING: the queue is what an operator works. */
export const QueueQuerySchema = z
  .object({
    status: z.enum(["PENDING", "VERIFIED", "SUSPENDED", "BANNED"]).optional(),
    limit: z.coerce.number().int().min(1).max(100).default(50),
    offset: z.coerce.number().int().min(0).max(100_000).default(0),
  })
  .strict();
export type QueueQuery = z.infer<typeof QueueQuerySchema>;

/**
 * A proposal band, in basis points of the reference price.
 *
 * ADR-0018: the range is OFF by default. An administrator may explicitly enable a band per
 * service × vehicle class; the stored bounds stay available for that decision at any time.
 */
export const ProposalRangeUpdateSchema = z
  .object({
    enabled: z.boolean().default(false),
    minBp: z.number().int().positive().max(20_000),
    maxBp: z.number().int().positive().max(20_000),
  })
  .strict()
  .refine((value) => value.maxBp >= value.minBp, {
    message: "maxBp must be at least minBp",
    path: ["maxBp"],
  });

export type ProposalRangeUpdate = z.infer<typeof ProposalRangeUpdateSchema>;

export const AuditQuerySchema = z
  .object({
    entityType: z.string().trim().min(1).max(100).optional(),
    entityId: z.string().trim().min(1).max(200).optional(),
    action: z.string().trim().min(1).max(100).optional(),
    limit: z.coerce.number().int().min(1).max(200).default(50),
    offset: z.coerce.number().int().min(0).max(1_000_000).default(0),
  })
  .strict();
export type AuditQuery = z.infer<typeof AuditQuerySchema>;

/**
 * One tariff draft, in integer minor units (AGENTS.md §6: money is never a float).
 *
 * The hard cap is part of the draft, not a hidden constant: an administrator sets `maxFareMinor`, the
 * database refuses a cap below the floor, and the quote engine can never exceed it (ADR-0010). The
 * schema mirrors the column CHECKs so a bad draft is a named 400 rather than a constraint error.
 */
export const TariffDraftSchema = z
  .object({
    name: z.string().trim().min(3).max(120).optional(),
    baseFareMinor: z.number().int().min(0).max(100_000_000),
    perKmMinor: z.number().int().min(0).max(100_000_000),
    minFareMinor: z.number().int().min(0).max(100_000_000),
    maxFareMinor: z.number().int().min(0).max(100_000_000),
    cancelFeeMinor: z.number().int().min(0).max(100_000_000),
    graceWindowSeconds: z.number().int().min(1).max(3600),
    nightSurchargeBp: z.number().int().min(0).max(20_000),
    remoteSurchargeBp: z.number().int().min(0).max(20_000),
    remoteThresholdKm: z.number().int().min(0).max(2000),
    nightWindowStartHour: z.number().int().min(0).max(23),
    nightWindowEndHour: z.number().int().min(1).max(24),
  })
  .strict()
  .superRefine((value, context) => {
    if (value.maxFareMinor < value.minFareMinor) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["maxFareMinor"],
        message: "the hard cap must be at least the minimum fare",
      });
    }
  });
export type TariffDraft = z.infer<typeof TariffDraftSchema>;

/** A dispute action (open or resolve) must say why, in words an appeal can quote. */
export const DisputeActionSchema = z
  .object({ reason: z.string().trim().min(3).max(1000) })
  .strict();
export type DisputeAction = z.infer<typeof DisputeActionSchema>;
