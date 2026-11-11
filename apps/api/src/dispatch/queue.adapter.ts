/**
 * The BullMQ producer side of dispatch.
 *
 * Why the API enqueues rather than dispatching inline: a round asks PostGIS for candidates and OSRM
 * for each candidate's road distance, which is a few hundred milliseconds on a quiet box and an
 * unbounded wait when OSRM is degraded. A customer tapping "confirm" must not wait for that, and a
 * request whose job was never enqueued must fail loudly rather than sit in SEARCHING forever.
 *
 * Redis is a hard requirement here (the worker cannot reach a queue that does not exist), so a
 * deployment without `REDIS_URL` fails the request rather than silently accepting it and never
 * dispatching — the exact quiet wrongness AGENTS.md §2.2 bans.
 */

import { Injectable, Logger, type OnModuleDestroy } from "@nestjs/common";
import { Queue } from "bullmq";
import { Redis } from "ioredis";
import {
  RoadHelpQueue,
  type DispatchJob,
  type DispatchQueuePort,
  type ExpiryJob,
} from "@roadhelp/dispatch";

export interface BullMqDispatchQueueOptions {
  /** The Redis connection string. Empty means "not configured", which is a failure, not a default. */
  readonly url: string | null;
}

@Injectable()
export class BullMqDispatchQueue implements DispatchQueuePort, OnModuleDestroy {
  private readonly logger = new Logger(BullMqDispatchQueue.name);
  private readonly connection: Redis;
  private readonly dispatchQueue: Queue;
  private readonly expiryQueue: Queue;

  constructor(options: BullMqDispatchQueueOptions) {
    if (options.url === null || options.url.length === 0) {
      throw new Error(
        "REDIS_URL is not set: the API cannot enqueue a dispatch round without a queue backend " +
          "(docs/SECURITY.md §3, Denial of service: a confirmed request would never be dispatched).",
      );
    }
    // The connection is shared by both queues: a producer opens one socket per queue otherwise, and
    // the worker's name for the same backend keeps the two sides recognisable in `redis-cli`.
    this.connection = new Redis(options.url, {
      // Fail fast instead of queueing: a command parked in the offline queue turns a refused enqueue
      // into an unbounded wait inside a request.
      enableOfflineQueue: false,
      maxRetriesPerRequest: 1,
      connectionName: "roadhelp-dispatch-producer",
    });
    const connection = { connection: this.connection };
    this.dispatchQueue = new Queue(RoadHelpQueue.DISPATCH, {
      ...connection,
      defaultJobOptions: {
        attempts: 3,
        backoff: { type: "exponential", delay: 2_000 },
        // A finished round's job is kept briefly so an operator can see what ran; it is not history.
        removeOnComplete: { age: 3_600, count: 1_000 },
        removeOnFail: { age: 86_400 },
      },
    });
    this.expiryQueue = new Queue(RoadHelpQueue.EXPIRY, {
      ...connection,
      defaultJobOptions: {
        attempts: 3,
        backoff: { type: "exponential", delay: 5_000 },
        removeOnComplete: { age: 3_600, count: 1_000 },
        removeOnFail: { age: 86_400 },
      },
    });
  }

  async enqueueDispatch(job: DispatchJob): Promise<void> {
    // The request id is the job id, so a duplicate enqueue (a client double-tapping confirm) does not
    // produce two rounds for one request.
    await this.dispatchQueue.add("round", job, { jobId: `${job.requestId}:${String(job.round)}` });
    this.logger.debug(`dispatch round ${String(job.round)} queued for request ${job.requestId}`);
  }

  async enqueueExpiry(job: ExpiryJob): Promise<void> {
    await this.expiryQueue.add("expire", job);
    this.logger.debug(
      `offer expiry queued${job.requestId === undefined ? "" : ` for request ${job.requestId}`}`,
    );
  }

  /** Close both queues and the connection, on shutdown. */
  async close(): Promise<void> {
    await this.dispatchQueue.close();
    await this.expiryQueue.close();
    this.connection.disconnect();
  }

  /**
   * Close the producer when the module is destroyed.
   *
   * Without this, an API that shuts down (a container stop, a test's `app.close()`) leaves the BullMQ
   * queues and their Redis client alive: ioredis reconnects, the socket is refused, it retries, and
   * every retry logs a ECONNREFUSED and a MaxRetriesPerRequestError. The health integration suite
   * printed ~120 lines of that per run — noise that looked like a broken dependency and was actually
   * a teardown that never happened.
   *
   * The method is ASYNC because Nest awaits it: a fire-and-forget close leaves BullMQ's own blocking
   * connections mid-handshake, and those surface as errors attributed to whichever test happened to
   * be running when they landed.
   */
  async onModuleDestroy(): Promise<void> {
    try {
      await this.close();
    } catch (error) {
      this.logger.warn(
        `the dispatch queue did not close cleanly: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }
}
