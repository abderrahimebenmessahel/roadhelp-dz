/**
 * Queue and job names.
 *
 * The names now live in `@roadhelp/dispatch`, which both the API (producer) and the worker (consumer)
 * depend on. Two definitions of a queue name is the failure this move prevents: the producer pushes
 * `dispatch-request`, the consumer listens on something else, and nothing fails — the job simply
 * never runs.
 *
 * This file re-exports the same surface the worker has always used, so no call site changes.
 */

export {
  JOBS,
  QUEUE_NAMES,
  RoadHelpQueue,
  dispatchJobFor,
  jobPhase,
  parseDispatchJob,
  parseExpiryJob,
  type DispatchJob,
  type ExpiryJob,
  type JobDescriptor,
  type RoadHelpQueueName,
} from "@roadhelp/dispatch";
