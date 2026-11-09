/**
 * Job processors.
 *
 * The rule each of them enforces: an unimplemented job FAILS LOUDLY (AGENTS.md §2.2). A processor that
 * returned success before Phase 2 would let a timed-out offer sit open forever while every metric
 * looked healthy — the exact failure this platform exists to prevent.
 */

import { Logger } from "@nestjs/common";
import { DomainError } from "@roadhelp/shared";
import { RoadHelpQueue, jobPhase, type RoadHelpQueueName } from "./job-names.js";

export interface ProcessContext {
  readonly log: (message: string) => void;
}

/**
 * The marker parameter of the Phase 2 processor contract.
 *
 * It is carried now so the Phase 2 implementation can log and retry through it without changing every
 * signature, and it is deliberately unused: a fail-loud processor reads nothing and writes nothing.
 */
export type UnusedContext = ProcessContext;

/** Base class: builds the fail-loud error so every unimplemented processor says the same thing. */
abstract class PhaseGatedProcessor {
  protected readonly logger: Logger;
  protected abstract readonly queue: RoadHelpQueueName;
  /** Overridden per processor; the default covers the Phase 2 dispatch jobs. */
  protected implementedInPhase = "Phase 2 (ROADMAP §2, backlog B-09/B-11)";

  /**
   * The name defaults to the concrete class, so a processor is constructible without arguments —
   * which is exactly how a fail-loud placeholder should read (and how the spec builds one).
   */
  constructor(name: string = new.target.name) {
    this.logger = new Logger(name);
  }

  /**
   * Throws, describing the phase that will implement the work.
   *
   * Synchronous, because a processor that has not been written has nothing to await; Phase 2 replaces
   * each of these with a real async implementation.
   */
  protected notImplemented(what: string): never {
    throw new DomainError(
      "feature_disabled",
      `${what} is routed to the "${this.queue}" queue but is not implemented until ${this.implementedInPhase}. ` +
        `Refusing to return success for work that has not been done (AGENTS.md §2.2).`,
      { queue: this.queue, phase: jobPhase(this.queue) },
    );
  }

  onModuleInit(): void {
    this.logger.log(`serving queue "${this.queue}" (implemented from ${this.implementedInPhase})`);
  }
}

/**
 * Offer expiry.
 *
 * When an offer times out, the request either gets another candidate or an admin escalation. In
 * Phase 0 the processor cannot even be constructed safely, because it would need the request state
 * machine's persistence to be real, so it refuses to run.
 */
export class OfferExpiryProcessor extends PhaseGatedProcessor {
  protected readonly queue = RoadHelpQueue.EXPIRY;

  process(offerId: string, _context: UnusedContext): never {
    this.logger.debug(`expiry job for offer ${offerId}`);
    return this.notImplemented("Offer expiry");
  }
}

/**
 * Dispatch rounds.
 *
 * A round picks candidates with PostGIS, asks OSRM for distance and ETA, and creates offers with
 * timeouts. The double-acceptance safety is a database constraint (ADR-0015), which is why this
 * processor is one of the last things built rather than one of the first.
 */
export class DispatchProcessor extends PhaseGatedProcessor {
  protected readonly queue = RoadHelpQueue.DISPATCH;

  process(requestId: string, _context: UnusedContext): never {
    this.logger.debug(`dispatch job for request ${requestId}`);
    return this.notImplemented("Dispatch round");
  }
}

/**
 * Retention purge.
 *
 * Deletes rows past their retention window. Idempotent by construction (a `DELETE ... WHERE sampled_at
 * < cutoff` is a no-op on a second run) and writes one audit-log row per run, so the number of rows
 * removed is provable rather than assumed.
 */
export class RetentionPurgeProcessor extends PhaseGatedProcessor {
  protected readonly queue = RoadHelpQueue.RETENTION;
  protected override implementedInPhase = "Phase 6 (ROADMAP §2, backlog B-20)";

  process(_context: UnusedContext): never {
    return this.notImplemented("Retention purge");
  }
}
