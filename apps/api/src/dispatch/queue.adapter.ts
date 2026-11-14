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
import {
  RoadHelpQueue,
  type DispatchJob,
  type DispatchQueuePort,
  type ExpiryJob,
} from "@roadhelp/dispatch";

export interface BullMqDispatchQueueOptions {
  /** The Redis connection string. Empty means "not configured", which is a failure, not a default. */
  readonly url: string | null;
  /**
   * Fail fast instead of queueing a command while the socket is down.
   *
   * This is the API's own `enqueueDispatch` behaviour, NOT BullMQ's internal setup: BullMQ opens its
   * own connections and does a version handshake on each, and a handshake that is told to fail fast
   * instead of waiting becomes an unhandled rejection the moment the socket goes away — which is how
   * a green suite goes red in whichever test was running when its Redis container stopped.
   */
  readonly enableOfflineQueue?: boolean | undefined;
}

@Injectable()
export class BullMqDispatchQueue implements DispatchQueuePort, OnModuleDestroy {
  private readonly logger = new Logger(BullMqDispatchQueue.name);
  private readonly dispatchQueue: Queue;
  private readonly expiryQueue: Queue;

  constructor(options: BullMqDispatchQueueOptions) {
    if (options.url === null || options.url.length === 0) {
      throw new Error(
        "REDIS_URL is not set: the API cannot enqueue a dispatch round without a queue backend " +
          "(docs/SECURITY.md §3, Denial of service: a confirmed request would never be dispatched).",
      );
    }
    // Each queue creates and OWNS its connection, which is BullMQ's own pattern and the reason the
    // shutdown is clean: `Queue.close()` closes the client it made, so nothing is left holding a
    // socket that is about to disappear underneath it. Sharing one client between two queues (and
    // their version handshakes) is what made the teardown reject with "Stream isn't writeable".
    const connection = {
      connection: {
        url: options.url,
        // The API's enqueue behaviour: a command that cannot be sent NOW fails, rather than sitting
        // in the offline queue and turning a refused dispatch into an unbounded wait inside a
        // request the driver is waiting on.
        enableOfflineQueue: options.enableOfflineQueue ?? false,
        maxRetriesPerRequest: 1,
        connectionName: "roadhelp-dispatch-producer",
      },
    };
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
    // The job id names the REQUEST and its round, and that is what makes a duplicate enqueue (a
    // client double-tapping confirm) produce no second round.
    //
    // But it also means a LATER round for the same request needs a different id: BullMQ does not
    // create a second job when a custom id already exists anywhere in Redis — including a job it
    // finished an hour earlier and is holding for `removeOnComplete` — so a round 2 keyed
    // "request:1" is silently dropped while round 1's completed job is still retained. Rounds past
    // the first therefore carry a unique suffix, and the REQUEST still dedupes its own retries
    // because those all carry round 1.
    const roundSuffix = job.round <= 1 ? "" : `:try${String(job.round)}`;
    await this.dispatchQueue.add("round", job, {
      jobId: `${job.requestId}:${String(job.round)}${roundSuffix}`,
    });
    this.logger.debug(`dispatch round ${String(job.round)} queued for request ${job.requestId}`);
  }

  /**
   * Resolve once the producer can actually enqueue.
   *
   * The socket connects asynchronously and a command sent before it is up is refused rather than
   * queued (`enableOfflineQueue: false`), so the first confirm after a boot would otherwise fail with
   * "unavailable" — a request the customer already paid attention to, refused for an infrastructure
   * reason. BullMQ's own queues each do a version handshake on first use, so this waits for both.
   */
  async whenReady(timeoutMs = 15_000): Promise<void> {
    const timer = setTimeout(() => {
      throw new Error(`the dispatch queue was not ready after ${String(timeoutMs)} ms`);
    }, timeoutMs);
    try {
      // Each queue owns its connection, and each does its own version handshake on it: waiting for
      // both is what "the producer can enqueue" means.
      await this.dispatchQueue.waitUntilReady();
      await this.expiryQueue.waitUntilReady();
    } finally {
      clearTimeout(timer);
    }
  }

  async enqueueExpiry(job: ExpiryJob): Promise<void> {
    await this.expiryQueue.add("expire", job);
    this.logger.debug(
      `offer expiry queued${job.requestId === undefined ? "" : ` for request ${job.requestId}`}`,
    );
  }

  /** Close both queues — and the connections each of them owns — on shutdown. */
  async close(): Promise<void> {
    // Closing a queue closes the client it created; nothing else holds a socket afterwards.
    await this.dispatchQueue.close();
    await this.expiryQueue.close();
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
    // No try/catch here: `close()` already handles a connection that is gone, and a shutdown path
    // that can throw is a shutdown path that can crash the process on its way out.
    await this.close();
  }
}
