/**
 * The queues both the API and the worker talk about.
 *
 * The names and the payload schemas live here, in the package both sides already depend on, because
 * the failure mode of a duplicated queue name is silent: the producer pushes `dispatch-request`, the
 * consumer listens on `dispatch-request-v2`, and nothing fails — the job simply never runs.
 *
 * Every payload is validated at BOTH ends (AGENTS.md §2.7): the producer refuses to enqueue a job it
 * cannot describe, and the consumer refuses to process a job whose payload does not match.
 */

import { z } from "zod";
import { OutOfRangeError } from "@roadhelp/shared";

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
  /** Recomputing the price market statistic from explicit driver proposals (ADR-0017). */
  MARKET_STATS: "market-stats",
} as const;

export type RoadHelpQueueName = (typeof RoadHelpQueue)[keyof typeof RoadHelpQueue];

/** Every queue name, for a consumer that wants to register them all. */
export const QUEUE_NAMES: readonly RoadHelpQueueName[] = Object.values(RoadHelpQueue);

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
  [RoadHelpQueue.MARKET_STATS]: {
    queue: RoadHelpQueue.MARKET_STATS,
    phase: 7,
    purpose:
      "Recompute the 30-day market statistic from explicit driver proposals only, suppress cells " +
      "with fewer than five proposals or three providers, and publish one cached snapshot.",
  },
};

export function jobPhase(queue: RoadHelpQueueName): number {
  return JOBS[queue].phase;
}

/** The uuid the database mints; validated here so a malformed job never reaches a query. */
const Uuid = z.string().uuid();

/** One dispatch round for one request. */
export const DispatchJobPayload = z.object({
  requestId: Uuid,
  /** Which round this job is, so a worker can refuse to run a stale round twice. */
  round: z.number().int().positive().default(1),
});

export type DispatchJob = z.infer<typeof DispatchJobPayload>;

/** The expiry sweep: every offer past its timeout is expired, and each affected request re-dispatches. */
export const ExpiryJobPayload = z.object({
  /** When present, only this request's offers are expired (a targeted cleanup). */
  requestId: Uuid.optional(),
});

export type ExpiryJob = z.infer<typeof ExpiryJobPayload>;

/** Parse a job payload at the boundary, naming the queue that delivered it. */
export function parseDispatchJob(payload: unknown): DispatchJob {
  const parsed = DispatchJobPayload.safeParse(payload);
  if (!parsed.success) {
    throw new RangeError(
      `a ${RoadHelpQueue.DISPATCH} job arrived with a malformed payload: ${parsed.error.issues
        .map((issue) => `${issue.path.join(".")} ${issue.message}`)
        .join("; ")}`,
    );
  }
  return parsed.data;
}

/** Parse an expiry payload at the boundary. */
export function parseExpiryJob(payload: unknown): ExpiryJob {
  const parsed = ExpiryJobPayload.safeParse(payload);
  if (!parsed.success) {
    throw new RangeError(
      `a ${RoadHelpQueue.EXPIRY} job arrived with a malformed payload: ${parsed.error.issues
        .map((issue) => `${issue.path.join(".")} ${issue.message}`)
        .join("; ")}`,
    );
  }
  return parsed.data;
}

/** The job the API enqueues for a freshly confirmed request. */
export function dispatchJobFor(requestId: string, round = 1): DispatchJob {
  const parsed = DispatchJobPayload.safeParse({ requestId, round });
  if (!parsed.success) {
    throw new OutOfRangeError(
      `cannot enqueue a dispatch job for "${requestId}": it is not a request id this system can name`,
    );
  }
  return parsed.data;
}

/**
 * The port the API uses to hand work to the worker (ADR: slow work never happens inside a request).
 *
 * The API is the producer and never the consumer, so this interface is deliberately one-directional.
 * Its adapter is BullMQ in production; a test supplies a recorder, so no integration test needs Redis
 * to prove that a confirmed request produced a dispatch job.
 */
export interface DispatchQueuePort {
  /** Ask the worker to run one dispatch round. */
  enqueueDispatch(job: DispatchJob): Promise<void>;
  /** Ask the worker to expire overdue offers and re-dispatch what is left without one. */
  enqueueExpiry(job: ExpiryJob): Promise<void>;
}
