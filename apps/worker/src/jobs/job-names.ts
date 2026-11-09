/**
 * Queue and job names.
 *
 * Every worker job lives here so that:
 *  - the API and the worker agree on the queue names without a shared runtime, and
 *  - a job that has not been implemented yet is visible as an explicit, named entry rather than a
 *    `TODO` buried in a file (AGENTS.md §2.2).
 *
 * The `phase` on each entry is the phase that implements the processor. `RoadHelpQueue.EXPIRY` is the
 * one queue the worker serves in Phase 0, because it is the only one that needs no database.
 */

export const RoadHelpQueue = {
  /** Offer expiry timers, and offer-dispatch polling driven by them. */
  EXPIRY: "offer-expiry",
  /** A new request that needs a dispatch round. */
  DISPATCH: "dispatch-request",
  /** Location and history purge; runs on a schedule. */
  RETENTION: "retention-purge",
  /** Outbound partner webhook delivery with retries. */
  WEBHOOK: "webhook-delivery",
  /** Aggregating coarse demand for the provider staging suggestions. */
  HEATMAP: "demand-heatmap",
} as const;

export type RoadHelpQueueName = (typeof RoadHelpQueue)[keyof typeof RoadHelpQueue];

export interface JobDescriptor {
  readonly queue: RoadHelpQueueName;
  readonly phase: number;
  /** What it does, and why it belongs on the worker rather than in a request. */
  readonly purpose: string;
}

export const JOBS: Readonly<Record<RoadHelpQueueName, JobDescriptor>> = {
  [RoadHelpQueue.EXPIRY]: {
    queue: RoadHelpQueue.EXPIRY,
    phase: 2,
    purpose:
      "Expire an offer after its timeout, then either re-dispatch or escalate. It is a timer, so it " +
      "must not hold a request; the worker owns it so the API stays responsive.",
  },
  [RoadHelpQueue.DISPATCH]: {
    queue: RoadHelpQueue.DISPATCH,
    phase: 2,
    purpose:
      "Run one dispatch round: pick the nearest eligible providers from PostGIS, ask OSRM for " +
      "distance and ETA, and create the offers with timeouts.",
  },
  [RoadHelpQueue.RETENTION]: {
    queue: RoadHelpQueue.RETENTION,
    phase: 6,
    purpose:
      "Delete data past its retention window (docs/DATA-MODEL.md §11). Idempotent, and it writes one " +
      "audit-log row per run so the purge is provable, not merely intended.",
  },
  [RoadHelpQueue.WEBHOOK]: {
    queue: RoadHelpQueue.WEBHOOK,
    phase: 6,
    purpose:
      "Deliver a signed event to a partner with exponential backoff and jitter, and record every " +
      "attempt. At-least-once by design; consumers deduplicate on the event id.",
  },
  [RoadHelpQueue.HEATMAP]: {
    queue: RoadHelpQueue.HEATMAP,
    phase: 5,
    purpose:
      "Aggregate past requests into coarse geohash counts, which drive the provider staging " +
      "suggestions. Aggregates only — never another provider's exact position.",
  },
};

export function jobPhase(queue: RoadHelpQueueName): number {
  return JOBS[queue].phase;
}
