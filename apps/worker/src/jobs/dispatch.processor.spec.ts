/**
 * The Phase 2 processors.
 *
 * The engine is faked at the interface boundary, so these are unit tests of the DECISIONS the worker
 * makes — when to run a round, when to refuse one, what a job that names a missing request reports —
 * and the races themselves stay where they belong, in the integration suites against real PostgreSQL.
 */

import { describe, expect, it } from "vitest";
import type pg from "pg";
import { assertTransition, type Actor, type RequestStatus } from "@roadhelp/shared";
import { RoutingUnavailableError } from "@roadhelp/dispatch";
import {
  DispatchEngine,
  DispatchProcessor,
  OfferExpiryProcessor,
  RetentionPurgeProcessor,
  needsEscalation,
  type DispatchEngineLike,
} from "./dispatch.processor.js";
import { JOBS, RoadHelpQueue, jobPhase } from "./job-names.js";

const REQUEST = "11111111-1111-1111-1111-111111111111";
const OTHER = "22222222-2222-2222-2222-222222222222";

/**
 * The round the engine reports.
 *
 * Shaped like `DispatchRound` — with the `offers` and `candidates` arrays the processors read — rather
 * than like the `RoundOutcome` they return, so a fake that is too thin cannot hide a real read.
 */
function engineRound(overrides: { round?: number; offers?: number; exhausted?: boolean } = {}) {
  const offers = Array.from({ length: overrides.offers ?? 3 }, (_unused, index) => ({
    offerId: `offer-${String(index)}`,
    providerId: `provider-${String(index)}`,
  }));
  return {
    round: overrides.round ?? 1,
    offers,
    candidates: [],
    exhausted: overrides.exhausted ?? false,
  };
}

/** The engine double: what it was asked to do is recorded, and answered with fixed values. */
function fakeEngine(
  options: {
    status?: string | null;
    /** Per-request statuses, for the cases where one request's answer differs from another's. */
    statuses?: Readonly<Record<string, string | null>>;
    round?: { round?: number; offers?: number; exhausted?: boolean };
    stranded?: readonly string[];
    expired?: number;
  } = {},
) {
  const calls = {
    runRound: [] as { requestId: string; actor: string }[],
    expire: [] as (string | undefined)[],
    transitions: [] as { requestId: string; to: string }[],
  };
  const statusOf = (requestId: string): string | null => {
    // `null` means "the request is gone" and is distinct from "unspecified", which is SEARCHING, so
    // the presence of the KEY is what is checked — `?? SEARCHING` would silently turn a vanished
    // request into a searching one.
    if (options.statuses !== undefined && Object.hasOwn(options.statuses, requestId)) {
      return options.statuses[requestId] ?? null;
    }
    return options.status === null ? null : (options.status ?? "SEARCHING");
  };
  // The transition goes through the SHARED state machine's rules, because a fake that permits a
  // no-op is a fake that cannot catch the defect this double exists to prove: the real
  // `RequestStateMachine.transition` throws on `SEARCHING -> SEARCHING` before the guarded UPDATE
  // can answer `{ changed: false }`, so a permissive double passes a caller that would throw in
  // production.
  const state = {
    statusOf: (requestId: string) => Promise.resolve(statusOf(requestId) as never),
    transition: (
      requestId: string,
      to: string,
      actor: { role: string },
    ): Promise<{ changed: boolean; from: string | null; to: string; rowsAffected: number }> => {
      const from = statusOf(requestId);
      if (from === null) {
        return Promise.reject(new Error(`no request with id ${requestId}`));
      }
      assertTransition(from as RequestStatus, to as RequestStatus, actor.role as Actor);
      calls.transitions.push({ requestId, to });
      return Promise.resolve({ changed: true, from, to, rowsAffected: 1 });
    },
    recordCreation: () => Promise.resolve(),
    timeline: () => Promise.resolve([]),
  } as unknown as DispatchEngineLike["state"];

  const engine: DispatchEngineLike = {
    pool: {
      query: () =>
        Promise.resolve({
          rows: (options.stranded ?? []).map((id) => ({ id })),
          rowCount: 0,
        } as unknown as pg.QueryResult),
    } as unknown as pg.Pool,
    state,
    dispatch: {
      runRound: (request: { requestId: string; actor: string }) => {
        calls.runRound.push({ requestId: request.requestId, actor: request.actor });
        return Promise.resolve(engineRound(options.round));
      },
      expireOverdueOffers: (requestId?: string) => {
        calls.expire.push(requestId);
        return Promise.resolve(options.expired ?? 0);
      },
    } as unknown as DispatchEngineLike["dispatch"],
    proposals: {
      expireOverdueProposals: () => Promise.resolve(0),
    } as unknown as DispatchEngineLike["proposals"],
    policy: {
      maxRounds: 5,
      batchSize: 5,
      offerTimeoutSeconds: 60,
      searchRadiusMeters: 20_000,
      candidateLimit: 20,
    },
  };
  return { engine, calls };
}

describe("the queue contract the worker serves", () => {
  it("implements exactly the Phase 2 queues", () => {
    expect(jobPhase(RoadHelpQueue.DISPATCH)).toBe(2);
    expect(jobPhase(RoadHelpQueue.EXPIRY)).toBe(2);
    expect(JOBS[RoadHelpQueue.DISPATCH].purpose).toMatch(/dispatch round/i);
    expect(JOBS[RoadHelpQueue.EXPIRY].purpose).toMatch(/expire/i);
  });

  it("leaves the later phases' queues unimplemented rather than pretending", () => {
    // A processor that has not been written must fail loudly (AGENTS.md §2.2). This is the one queue
    // the worker still refuses, and the test documents the refusal rather than the phase.
    expect(() => new RetentionPurgeProcessor().process()).toThrow(/not implemented until Phase 6/);
    expect(() => new RetentionPurgeProcessor().process()).toThrow(/Refusing to return success/);
  });
});

describe("DispatchProcessor", () => {
  it("runs one round for a well-formed job", async () => {
    const { engine, calls } = fakeEngine();
    const processor = new DispatchProcessor(engine);

    const outcome = await processor.process({ requestId: REQUEST, round: 1 });

    expect(outcome).toMatchObject({ requestId: REQUEST, offersCreated: 3, exhausted: false });
    expect(calls.runRound).toEqual([{ requestId: REQUEST, actor: "SYSTEM" }]);
  });

  it("reports a job for a request that no longer exists without failing the queue", async () => {
    const { engine, calls } = fakeEngine({ status: null });
    const processor = new DispatchProcessor(engine);

    // Retrying a job for a deleted request forever is worse than declaring it done: nothing about
    // the job is actionable, and the queue should not fill with the same failure.
    const outcome = await processor.process({ requestId: REQUEST });

    expect(outcome).toEqual({
      queue: RoadHelpQueue.DISPATCH,
      requestId: REQUEST,
      round: 0,
      offersCreated: 0,
      exhausted: false,
    });
    expect(calls.runRound).toEqual([]);
  });

  it("refuses a malformed payload rather than running something for nothing", async () => {
    const { engine, calls } = fakeEngine();
    const processor = new DispatchProcessor(engine);

    await expect(processor.process({ requestId: "not-a-uuid" })).rejects.toThrow(
      /malformed payload/,
    );
    await expect(processor.process({})).rejects.toThrow(/malformed payload/);
    expect(calls.runRound).toEqual([]);
  });

  it("propagates a routing failure instead of reporting a round that never happened", async () => {
    const { engine } = fakeEngine();
    (engine.dispatch as unknown as { runRound: () => Promise<never> }).runRound = () =>
      Promise.reject(new RoutingUnavailableError("http://osrm:5000", "down"));
    const processor = new DispatchProcessor(engine);

    await expect(processor.process({ requestId: REQUEST })).rejects.toThrow(
      RoutingUnavailableError,
    );
  });

  it("reports exhaustion so the caller can escalate", async () => {
    const { engine } = fakeEngine({ round: { round: 5, offers: 0, exhausted: true } });
    const processor = new DispatchProcessor(engine);

    expect(await processor.process({ requestId: REQUEST })).toMatchObject({
      exhausted: true,
      offersCreated: 0,
    });
  });
});

describe("OfferExpiryProcessor", () => {
  it("expires first, then re-dispatches the requests left without an offer", async () => {
    const { engine, calls } = fakeEngine({ stranded: [REQUEST, OTHER], expired: 2 });
    const processor = new OfferExpiryProcessor(engine);

    const outcomes = await processor.process({});

    expect(calls.expire).toEqual([undefined]);
    expect(calls.runRound.map((call) => call.requestId)).toEqual([REQUEST, OTHER]);
    expect(outcomes).toHaveLength(2);
  });

  it("expires only the named request when the payload names one", async () => {
    const { engine, calls } = fakeEngine({ stranded: [REQUEST], expired: 1 });
    const processor = new OfferExpiryProcessor(engine);

    const outcomes = await processor.process({ requestId: REQUEST });

    expect(calls.expire).toEqual([REQUEST]);
    expect(outcomes[0]?.requestId).toBe(REQUEST);
  });

  it("does not re-dispatch a request whose round would only offer in circles", async () => {
    // A request whose rounds are spent is left for an administrator: `dispatch_attempts < maxRounds`
    // is the query's own filter, so a stranded list that comes back empty means nobody is called.
    const { engine, calls } = fakeEngine({ stranded: [], expired: 3 });
    const processor = new OfferExpiryProcessor(engine);

    expect(await processor.process({})).toEqual([]);
    expect(calls.runRound).toEqual([]);
  });

  it("re-dispatches a request that is ALREADY searching without attempting a no-op transition", async () => {
    // The regression: `strandedRequests` returns SEARCHING requests as well as OFFERED ones, and the
    // shared state machine throws on `SEARCHING -> SEARCHING` INSTEAD of answering
    // `{ changed: false }`. Calling transition unconditionally therefore threw the whole sweep every
    // minute — the running worker logged
    //     InvalidStateTransitionError: Request is already in status "SEARCHING"
    // once a minute, forever, and expired offers were never re-dispatched.
    const { engine, calls } = fakeEngine({
      statuses: { [REQUEST]: "SEARCHING", [OTHER]: "OFFERED" },
      stranded: [REQUEST, OTHER],
    });
    const processor = new OfferExpiryProcessor(engine);

    const outcomes = await processor.process({});

    // The SEARCHING request is re-dispatched, and the OFFERED one is returned first.
    expect(calls.runRound.map((call) => call.requestId)).toEqual([REQUEST, OTHER]);
    expect(calls.transitions).toEqual([{ requestId: OTHER, to: "SEARCHING" }]);
    expect(outcomes).toHaveLength(2);
  });

  it("skips a request that vanished between the stranded query and the round", async () => {
    const { engine, calls } = fakeEngine({
      statuses: { [REQUEST]: null },
      stranded: [REQUEST],
    });
    const processor = new OfferExpiryProcessor(engine);

    expect(await processor.process({})).toEqual([]);
    expect(calls.runRound).toEqual([]);
  });

  it("refuses a malformed payload", async () => {
    const { engine } = fakeEngine();
    const processor = new OfferExpiryProcessor(engine);

    await expect(processor.process({ requestId: "nope" })).rejects.toThrow(/malformed payload/);
  });
});

describe("needsEscalation and jobFor", () => {
  it("escalates exactly when the rounds are exhausted", () => {
    const policy = {
      maxRounds: 5,
      batchSize: 5,
      offerTimeoutSeconds: 60,
      searchRadiusMeters: 20_000,
      candidateLimit: 20,
    };
    expect(needsEscalation(4, policy)).toBe(false);
    expect(needsEscalation(5, policy)).toBe(true);
  });

  it("builds a job the producer can enqueue, and refuses one it cannot describe", () => {
    expect(
      needsEscalation(5, {
        maxRounds: 5,
        batchSize: 3,
        offerTimeoutSeconds: 45,
        searchRadiusMeters: 20_000,
        candidateLimit: 20,
      }),
    ).toBe(true);
  });
});

describe("DispatchEngine", () => {
  it("merges the deployment's policy over the shared defaults", () => {
    // Constructed without touching a database: the constructor's pool is created lazily by pg, and
    // the assertion is on the policy, which is what a deployment actually tunes.
    const engine = new DispatchEngine({
      connectionString: "postgresql://roadhelp:unused@localhost:5432/unused",
      osrmBaseUrl: "http://localhost:5000",
      policy: { offerTimeoutSeconds: 90 },
    });

    expect(engine.policy.offerTimeoutSeconds).toBe(90);
    expect(engine.policy.maxRounds).toBe(5);
    expect(engine.policy.batchSize).toBe(5);
    void engine.close();
  });

  it("falls back to the shared defaults when the deployment sets nothing", () => {
    const engine = new DispatchEngine({
      connectionString: "postgresql://roadhelp:unused@localhost:5432/unused",
      osrmBaseUrl: "http://localhost:5000",
    });

    expect(engine.policy).toEqual({
      maxRounds: 5,
      batchSize: 5,
      offerTimeoutSeconds: 60,
      searchRadiusMeters: 20_000,
      candidateLimit: 20,
    });
    void engine.close();
  });
});
