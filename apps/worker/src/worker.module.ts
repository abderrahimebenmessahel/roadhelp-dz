/**
 * The worker module: real BullMQ workers for the queues Phase 2 implements.
 *
 * Redis is a HARD requirement (it was in Phase 0 and still is): it is not a cache here, it holds the
 * work that must not be lost. If Redis is unreachable the worker fails to start, because silently
 * running with an empty queue would look healthy while no job would ever run (docs/SECURITY.md §3,
 * Denial of service).
 *
 * Phase 2 replaces the Phase 0 keep-alive timer with workers that hold real connections, which is
 * what keeps the process — and therefore the container — alive. A worker that exits because nothing
 * referenced its socket is the failure the keep-alive papered over; now the connection does the job.
 */

import {
  Injectable,
  Logger,
  Module,
  type OnModuleDestroy,
  type OnModuleInit,
} from "@nestjs/common";
import { Queue, Worker, type Processor } from "bullmq";
import { Redis } from "ioredis";
import { DomainError } from "@roadhelp/shared";
import {
  QUEUE_NAMES,
  RoadHelpQueue,
  parseExpiryJob,
  type RoadHelpQueueName,
} from "@roadhelp/dispatch";
import {
  DispatchEngine,
  DispatchProcessor,
  OfferExpiryProcessor,
} from "./jobs/dispatch.processor.js";
import { JOBS, jobPhase } from "./jobs/job-names.js";
import { MarketStatsProcessor } from "./jobs/market-stats.processor.js";

@Injectable()
export class RedisConnection {
  private readonly logger = new Logger(RedisConnection.name);
  readonly url: string;

  constructor(url: string) {
    this.url = url;
  }

  /** Validate the queue backend without connecting, so a bad configuration fails the boot. */
  probe(): Promise<void> {
    return Promise.resolve(this.validate());
  }

  /** The validation itself. Pure and synchronous, so it can be unit-tested directly. */
  validate(): void {
    if (this.url.length === 0) {
      throw new DomainError(
        "integration_not_configured",
        "REDIS_URL is not set; the worker cannot start without a queue backend " +
          "(docs/SECURITY.md §3, Denial of service).",
      );
    }

    let parsed: URL;
    try {
      parsed = new URL(this.url);
    } catch {
      throw new DomainError(
        "integration_not_configured",
        `REDIS_URL "${this.url}" is not a valid URL.`,
      );
    }

    if (parsed.protocol !== "redis:" && parsed.protocol !== "rediss:") {
      throw new DomainError(
        "integration_not_configured",
        `REDIS_URL must use the redis: or rediss: scheme, received "${parsed.protocol}".`,
      );
    }
    this.logger.log(`queue backend configured: ${parsed.host}`);
  }
}

/** The engine the Phase 2 processors share, built from the worker's own environment. */
export function createDispatchEngine(env: NodeJS.ProcessEnv): DispatchEngine {
  return new DispatchEngine({
    connectionString: requireEnv(env, "DATABASE_URL"),
    osrmBaseUrl: requireEnv(env, "OSRM_BASE_URL"),
    osrmTimeoutMs: numberOr(env["OSRM_TIMEOUT_MS"], 2_500),
    policy: {
      offerTimeoutSeconds: numberOr(env["OFFER_TIMEOUT_SECONDS"], 60),
      maxRounds: numberOr(env["MAX_DISPATCH_ROUNDS"], 5),
    },
    // The worker expires overdue proposals too; reading the same variable the API uses keeps both
    // processes on one effective TTL instead of the worker silently falling back to a hard-coded 60.
    proposalTtlSeconds: numberOr(env["PROPOSAL_TTL_SECONDS"], 60),
    // ADR-0018: the API computes offers with this same technical ceiling; both processes must agree.
    proposalMaxDzd: numberOr(env["PROPOSAL_MAX_DZD"], 10_000_000),
  });
}

function requireEnv(env: NodeJS.ProcessEnv, name: string): string {
  const value = env[name];
  if (value === undefined || value.length === 0) {
    throw new DomainError(
      "integration_not_configured",
      `${name} is not set; the worker cannot serve the dispatch queues without it (AGENTS.md §2.2).`,
    );
  }
  return value;
}

function numberOr(raw: string | undefined, fallback: number): number {
  if (raw === undefined) return fallback;
  const parsed = Number(raw);
  return Number.isFinite(parsed) ? parsed : fallback;
}

/** How often the sweep runs, so an offer expires even if nobody asks for it to. */
const EXPIRY_SWEEP_CRON = "*/1 * * * *";

/** How often the market statistic is recomputed. Five minutes keeps a proposal visible quickly. */
const MARKET_STATS_CRON = "*/5 * * * *";

/** The registry that serves the queues and keeps the process alive doing it. */
@Injectable()
export class QueueRegistry implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(QueueRegistry.name);
  private readonly engine: DispatchEngine;
  private readonly workers: Worker[] = [];
  private readonly sweeper: Queue;
  private readonly marketQueue: Queue;
  private readonly marketCache: Redis;

  constructor(private readonly redis: RedisConnection) {
    this.engine = createDispatchEngine(process.env);
    this.sweeper = new Queue(RoadHelpQueue.EXPIRY, { connection: { url: this.redis.url } });
    this.marketQueue = new Queue(RoadHelpQueue.MARKET_STATS, {
      connection: { url: this.redis.url },
    });
    this.marketCache = new Redis(this.redis.url, {
      enableOfflineQueue: false,
      maxRetriesPerRequest: 1,
      connectionName: "roadhelp-market-stats-writer",
    });
  }

  async onModuleInit(): Promise<void> {
    await this.redis.probe();

    this.openWorker(RoadHelpQueue.DISPATCH, new DispatchProcessor(this.engine));
    this.openWorker(RoadHelpQueue.EXPIRY, new OfferExpiryProcessor(this.engine));
    this.openWorker(
      RoadHelpQueue.MARKET_STATS,
      new MarketStatsProcessor(this.engine.pool, this.marketCache),
    );

    for (const queue of QUEUE_NAMES) {
      const phase = jobPhase(queue);
      if (queue !== RoadHelpQueue.DISPATCH && queue !== RoadHelpQueue.EXPIRY) {
        // A queue with no implementation is NOT served: it stays idle rather than being consumed by a
        // processor that would report success for work nobody did (AGENTS.md §2.2).
        this.logger.log(
          `${queue}: not implemented in this phase (ROADMAP Phase ${String(phase)}) — left idle`,
        );
      }
    }

    // A repeatable sweep, so offers expire on their own even if the API never enqueues an expiry job.
    // The job id is stable, so a restart re-registers rather than duplicating it.
    await this.sweeper.add("sweep", parseExpiryJob({}), {
      repeat: { pattern: EXPIRY_SWEEP_CRON },
      jobId: "expiry-sweep",
      removeOnComplete: { age: 3_600 },
    });
    this.logger.log(`offer expiry sweep scheduled (${EXPIRY_SWEEP_CRON})`);

    await this.marketQueue.add(
      "snapshot",
      {},
      {
        repeat: { pattern: MARKET_STATS_CRON },
        jobId: "market-stats-snapshot",
        removeOnComplete: { age: 3_600 },
      },
    );
    this.logger.log(`market statistics scheduled (${MARKET_STATS_CRON})`);
  }

  async onModuleDestroy(): Promise<void> {
    for (const worker of this.workers) {
      await worker.close();
    }
    await this.sweeper.close();
    await this.marketQueue.close();
    this.marketCache.disconnect();
    await this.engine.close();
  }

  /** Open one worker for one queue. Its failure is logged, and the queue retries with backoff. */
  private openWorker(
    queue: RoadHelpQueueName,
    processor: { process(payload: unknown): Promise<unknown> },
  ): void {
    const handle = async (job: { data: unknown }): Promise<unknown> => processor.process(job.data);
    const worker = new Worker(queue, handle as unknown as Processor, {
      connection: { url: this.redis.url },
      concurrency: 5,
    });
    worker.on("failed", (job, error) => {
      this.logger.error(`${queue} job ${String(job?.id ?? "unknown")} failed: ${error.message}`);
    });
    this.workers.push(worker);
    this.logger.log(`${queue}: serving (${JOBS[queue].purpose})`);
  }
}

@Module({
  providers: [
    {
      provide: RedisConnection,
      useFactory: (): RedisConnection => new RedisConnection(process.env["REDIS_URL"] ?? ""),
    },
    QueueRegistry,
  ],
})
export class WorkerModule {}
