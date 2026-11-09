import { Injectable, Logger, Module, type OnModuleInit } from "@nestjs/common";
import { DomainError } from "@roadhelp/shared";
import { RoadHelpQueue, jobPhase, JOBS, type RoadHelpQueueName } from "./jobs/job-names.js";
import {
  DispatchProcessor,
  OfferExpiryProcessor,
  RetentionPurgeProcessor,
} from "./jobs/processors.js";

/**
 * Redis is a HARD requirement for the worker.
 *
 * It is not a cache here: it holds the queue of work that must not be lost. If Redis is unreachable
 * the worker fails to start, because silently running with an empty queue would look healthy while
 * no job would ever run (docs/SECURITY.md, Denial of service).
 */
@Injectable()
export class RedisConnection {
  private readonly logger = new Logger(RedisConnection.name);
  constructor(readonly url: string) {}

  /**
   * Validate the queue backend without connecting.
   *
   * It stays async in spirit: Phase 2 turns this into a real `PING` against Redis, and the callers
   * already await it, so the signature does not have to change. Phase 0 validates the configuration,
   * which is the failure it can actually detect today.
   */
  /**
   * Validate the queue backend without connecting.
   *
   * It stays async in shape: Phase 2 turns this into a real `PING` against Redis, and the callers
   * already await it, so the signature does not have to change. Phase 0 validates the configuration,
   * which is the failure it can actually detect today.
   */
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

@Injectable()
export class QueueRegistry implements OnModuleInit {
  private readonly logger = new Logger(QueueRegistry.name);
  private readonly implementations = new Map<RoadHelpQueueName, () => unknown>();

  constructor(
    private readonly redis: RedisConnection,
    offerExpiry: OfferExpiryProcessor,
    dispatch: DispatchProcessor,
    retentionPurge: RetentionPurgeProcessor,
  ) {
    this.implementations.set(RoadHelpQueue.EXPIRY, () => offerExpiry);
    this.implementations.set(RoadHelpQueue.DISPATCH, () => dispatch);
    this.implementations.set(RoadHelpQueue.RETENTION, () => retentionPurge);
  }

  async onModuleInit(): Promise<void> {
    await this.redis.probe();
    for (const [queue, factory] of this.implementations) {
      const processor = factory() as { onModuleInit?: () => void };
      if (typeof processor.onModuleInit === "function") processor.onModuleInit();
      this.logger.log(
        `${queue}: implemented from Phase ${String(jobPhase(queue))} (${JOBS[queue].purpose})`,
      );
    }
  }
}

@Module({
  providers: [
    {
      provide: RedisConnection,
      useFactory: () => new RedisConnection(process.env["REDIS_URL"] ?? ""),
    },
    OfferExpiryProcessor,
    DispatchProcessor,
    RetentionPurgeProcessor,
    QueueRegistry,
  ],
})
export class WorkerModule {}
