/**
 * The Phase 2 processors: a dispatch round, and the offer-expiry sweep that follows it.
 *
 * Both belong to the worker because they are timers: a customer's request must not wait for a
 * provider who is not going to answer, and a request whose offers have all expired must get another
 * round without anybody asking. The dispatch ENGINE is `@roadhelp/dispatch` — the same code the API's
 * accept route runs — so there is one implementation of the ranking, the offers and the guarded
 * acceptance, not one per process.
 *
 * The rule from Phase 0 still holds for the queues this file does NOT implement: a processor that has
 * not been written refuses to run rather than reporting success (AGENTS.md §2.2).
 */

import { Logger } from "@nestjs/common";
import pg from "pg";
import { DEFAULT_DISPATCH_POLICY, DomainError, type DispatchPolicy } from "@roadhelp/shared";
import {
  DispatchService,
  OsrmRouting,
  ProposalService,
  RequestStateMachine,
  dispatchJobFor,
  parseDispatchJob,
  parseExpiryJob,
  shouldEscalate,
  type ExpiryJob,
} from "@roadhelp/dispatch";
import { RoadHelpQueue } from "./job-names.js";

export interface DispatchEngineOptions {
  readonly connectionString: string;
  readonly osrmBaseUrl: string;
  /** Overrides on top of the shared defaults, so a deployment tunes a round without a rebuild. */
  readonly policy?: Partial<DispatchPolicy>;
  readonly osrmTimeoutMs?: number;
  readonly proposalTtlSeconds?: number;
  readonly proposalMaxDzd?: number;
}

/**
 * What the processors need from the engine.
 *
 * Declared as an interface so a unit test can hand them fakes: the concrete `DispatchEngine` opens a
 * real pool in its constructor, and a processor tested through it is an integration test wearing a
 * unit test's clothes.
 */
export interface DispatchEngineLike {
  readonly dispatch: DispatchService;
  readonly state: RequestStateMachine;
  readonly proposals: ProposalService;
  readonly pool: pg.Pool;
  readonly policy: DispatchPolicy;
}

/** What one processor run reports, so the caller can tell what actually happened. */
export interface RoundOutcome {
  readonly queue: string;
  readonly requestId: string;
  /** 0 when no offer could be made — a truthful "nobody was available", never a silent zero. */
  readonly round: number;
  readonly offersCreated: number;
  readonly exhausted: boolean;
}

/** The engine, assembled once and shared by both processors. */
export class DispatchEngine implements DispatchEngineLike {
  readonly pool: pg.Pool;
  readonly dispatch: DispatchService;
  readonly state: RequestStateMachine;
  readonly proposals: ProposalService;
  readonly policy: DispatchPolicy;

  constructor(options: DispatchEngineOptions) {
    this.policy = { ...DEFAULT_DISPATCH_POLICY, ...(options.policy ?? {}) };
    this.pool = new pg.Pool({ connectionString: options.connectionString });
    this.state = new RequestStateMachine(this.pool);
    this.dispatch = new DispatchService(
      this.pool,
      new OsrmRouting({
        baseUrl: options.osrmBaseUrl,
        timeoutMs: options.osrmTimeoutMs ?? 2_500,
      }),
      this.state,
      this.policy,
      options.proposalMaxDzd,
    );
    this.proposals = new ProposalService(this.pool, this.state, options.proposalTtlSeconds ?? 60);
  }

  async close(): Promise<void> {
    await this.pool.end();
  }
}

export class DispatchProcessor {
  private readonly logger = new Logger(DispatchProcessor.name);
  readonly queue = RoadHelpQueue.DISPATCH;

  constructor(private readonly engine: DispatchEngineLike) {}

  /**
   * Run one dispatch round for one request.
   *
   * A malformed payload is refused rather than guessed at: a job whose request id is not a uuid is a
   * producer bug, and running "something" for it would look like progress.
   */
  async process(payload: unknown): Promise<RoundOutcome> {
    const job = parseDispatchJob(payload);
    const status = await this.engine.state.statusOf(job.requestId);
    if (status === null) {
      // A job for a request that does not exist is DONE, not failed: retrying it would fill the log
      // with the same failure forever, and nothing about the job is actionable.
      this.logger.warn(`dispatch job for ${job.requestId}: no such request`);
      return {
        queue: this.queue,
        requestId: job.requestId,
        round: 0,
        offersCreated: 0,
        exhausted: false,
      };
    }

    // The engine reads the request's own pickup, problem type and vehicle class, so a job payload can
    // never tell dispatch where to send a provider.
    const round = await this.engine.dispatch.runRound({
      requestId: job.requestId,
      actor: "SYSTEM",
    });
    return {
      queue: this.queue,
      requestId: job.requestId,
      round: round.round,
      offersCreated: round.offers.length,
      exhausted: round.exhausted,
    };
  }
}

export class OfferExpiryProcessor {
  private readonly logger = new Logger(OfferExpiryProcessor.name);
  readonly queue = RoadHelpQueue.EXPIRY;

  constructor(private readonly engine: DispatchEngineLike) {}

  /**
   * Expire overdue offers, then re-dispatch every request that is left without one.
   *
   * The order matters: expire FIRST, so a provider who answered a second before the timer landed is
   * not swept up, and only then look for requests that need another round. A request whose offers are
   * all gone but whose rounds are not gets the next one; a request with no rounds left is left alone
   * for an administrator, because offering it again would be offering in circles.
   */
  async process(payload: unknown): Promise<readonly RoundOutcome[]> {
    const job: ExpiryJob = parseExpiryJob(payload);
    // Proposals first: a proposal whose TTL ended closes its offer, and only then is the request
    // "without an open offer" and eligible for another round.
    const proposalsExpired = await this.engine.proposals.expireOverdueProposals(job.requestId);
    const expired = await this.engine.dispatch.expireOverdueOffers(job.requestId);

    const outcomes: RoundOutcome[] = [];
    for (const requestId of await this.strandedRequests()) {
      // The engine refuses a round that starts from anything but SEARCHING, so a request left in
      // OFFERED is returned to SEARCHING first (OFFERED -> SEARCHING is legal): the sweep cannot
      // double-offer a job, because a second sweep finds offers already open and leaves it alone.
      //
      // The status is READ FIRST, because the shared state machine rejects a no-op transition
      // outright — "Request is already in status SEARCHING" is an IllegalRequestTransitionError, not
      // a `{ changed: false }` — and `strandedRequests` returns SEARCHING requests as well as
      // OFFERED ones. Calling transition unconditionally therefore threw the whole sweep every
      // minute, and expired offers were never re-dispatched.
      const status = await this.engine.state.statusOf(requestId);
      if (status === null) continue;
      if (status !== "SEARCHING") {
        const returned = await this.engine.state.transition(
          requestId,
          "SEARCHING",
          { id: null, role: "SYSTEM" },
          { reason: "the offers expired or were taken; the request is looking again" },
        );
        // Another actor moved it (an API round, an acceptance): leave it to them rather than
        // re-dispatching a request that is no longer looking.
        if (!returned.changed) continue;
      }
      const round = await this.engine.dispatch.runRound({ requestId, actor: "SYSTEM" });
      outcomes.push({
        queue: this.queue,
        requestId,
        round: round.round,
        offersCreated: round.offers.length,
        exhausted: round.exhausted,
      });
    }

    // A request whose rounds are spent without a single offer is escalated by being named: nothing
    // about it is actionable automatically, and silence is the failure mode this phase is closing.
    const exhausted = await this.engine.pool.query<{ id: string }>(
      `SELECT r.id FROM service_requests r
        WHERE r.status IN ('OFFERED', 'SEARCHING')
          AND r.dispatch_attempts >= $1
          AND NOT EXISTS (
            SELECT 1 FROM offers o
             WHERE o.request_id = r.id AND o.status IN ('OFFERED', 'PROPOSED')
          )`,
      [this.engine.policy.maxRounds],
    );
    for (const row of exhausted.rows) {
      this.logger.warn(
        `request ${row.id} has no offer after ${String(this.engine.policy.maxRounds)} rounds: an ` +
          `administrator must take it`,
      );
    }

    this.logger.log(
      `expired ${String(proposalsExpired)} proposal(s) and ${String(expired)} offer(s); ` +
        `${String(outcomes.length)} request(s) re-dispatched; ` +
        `${String(exhausted.rows.length)} escalated`,
    );
    return outcomes;
  }

  /**
   * Requests with nothing left to answer, and rounds still to spend.
   *
   * Both OFFERED and SEARCHING are stranded here, and that is the fix for a defect the Phase 2
   * security audit caught: a round whose every candidate insert hit a unique violation leaves the
   * request in SEARCHING with no offers and NO transition to OFFERED, so a sweeper watching only
   * OFFERED never saw it again — a silent no-dispatch, which AGENTS.md §2.2 bans. `dispatch_attempts`
   * is incremented on every round (whether or not it offered anyone), so the sweep touches a request
   * at most `maxRounds` times and then leaves it for an administrator rather than looping forever.
   */
  private async strandedRequests(): Promise<readonly string[]> {
    const result = await this.engine.pool.query<{ id: string }>(
      `SELECT r.id FROM service_requests r
        WHERE r.status IN ('OFFERED', 'SEARCHING')
          AND r.dispatch_attempts < $1
          AND NOT EXISTS (
            SELECT 1 FROM offers o
             WHERE o.request_id = r.id AND o.status IN ('OFFERED', 'PROPOSED')
          )`,
      [this.engine.policy.maxRounds],
    );
    return result.rows.map((row) => row.id);
  }
}

/**
 * The retention purge, still not implemented, and still refusing to report success.
 *
 * Phase 6 owns it. Until then a job that arrives here fails loudly rather than being logged as done
 * (AGENTS.md §2.2): a purge that "succeeded" while deleting nothing is the quiet wrongness this rule
 * exists to prevent.
 */
export class RetentionPurgeProcessor {
  private readonly logger = new Logger(RetentionPurgeProcessor.name);
  readonly queue = RoadHelpQueue.RETENTION;

  process(): never {
    this.logger.debug("retention job received");
    throw new DomainError(
      "feature_disabled",
      `Retention purge is routed to the "${this.queue}" queue but is not implemented until Phase 6 ` +
        `(ROADMAP §2, backlog B-20). Refusing to return success for work that has not been done ` +
        `(AGENTS.md §2.2).`,
    );
  }
}

/** True when a round has spent the deployment's rounds and an administrator must take it. */
export function needsEscalation(round: number, policy: DispatchPolicy): boolean {
  return shouldEscalate(round, policy);
}

/** The job a round's caller enqueues, validated here rather than trusted. */
export function jobFor(requestId: string, round = 1): ReturnType<typeof dispatchJobFor> {
  return dispatchJobFor(requestId, round);
}
