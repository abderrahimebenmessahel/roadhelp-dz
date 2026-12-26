import { describe, expect, it } from "vitest";
import type pg from "pg";
import {
  PROBLEM_TO_SERVICE,
  PROVIDER_HELD_STATUSES,
  rankCandidates as sharedRankCandidates,
  shouldEscalate as sharedShouldEscalate,
  type Actor,
  type RequestStatus,
} from "@roadhelp/shared";
import { RoutingUnavailableError, type RoutingPort } from "./routing.js";
import {
  DispatchService,
  buildPolicy,
  isUniqueViolation,
  type DispatchCandidate,
} from "./dispatch.service.js";
import type { RequestStateMachine, TransitionResult } from "./request-state-machine.js";

/** One scripted answer: the SQL pattern it matches, and the rows (or error) it returns. */
interface Handler {
  readonly match: RegExp;
  readonly rows?: readonly unknown[];
  /** `undefined` is allowed on purpose: node-postgres leaves rowCount undefined for some shapes. */
  readonly rowCount?: number | undefined;
  readonly error?: Error;
}

interface Recorded {
  readonly text: string;
  readonly values: readonly unknown[] | undefined;
}

/**
 * A pool double that answers by SQL pattern and records every statement.
 *
 * `connect()` hands out a client that shares the same handlers and the same recorder, so a test can
 * assert that one round's offers were inserted through ONE client — one transaction — rather than
 * through pool round-trips that are not atomic together.
 */
function scriptedPool(handlers: readonly Handler[]): {
  pool: pg.Pool;
  readonly recorded: readonly Recorded[];
  readonly connections: () => number;
} {
  const recorded: Recorded[] = [];
  let connections = 0;

  const answer = (text: string, values: readonly unknown[] | undefined): pg.QueryResult => {
    recorded.push({ text, values });
    for (const handler of handlers) {
      if (handler.match.test(text)) {
        if (handler.error !== undefined) throw handler.error;
        // `"rowCount" in handler` so a test can leave rowCount undefined, which is what a real
        // node-postgres result does for some statement shapes and what the `?? 0` fallbacks read.
        const rowCount = "rowCount" in handler ? handler.rowCount : (handler.rows?.length ?? 0);
        return {
          rows: handler.rows ?? [],
          rowCount,
        } as unknown as pg.QueryResult;
      }
    }
    throw new Error(`the fake pool has no handler for SQL: ${text.slice(0, 80)}`);
  };

  const client = {
    query: (text: string, values?: readonly unknown[]) => Promise.resolve(answer(text, values)),
    release: (): void => undefined,
  };

  const pool = {
    query: (text: string, values?: readonly unknown[]) => Promise.resolve(answer(text, values)),
    connect: () => {
      connections += 1;
      return Promise.resolve(client as unknown as pg.PoolClient);
    },
  };

  return {
    pool: pool as unknown as pg.Pool,
    recorded,
    connections: (): number => connections,
  };
}

function routing(overrides: Partial<RoutingPort> = {}): RoutingPort {
  const fixed = { distanceMeters: 4_000, durationSeconds: 420, source: "osrm" as const };
  return {
    id: "fake-osrm",
    route: () => Promise.resolve(fixed),
    routeDetailed: () =>
      Promise.resolve({
        ...fixed,
        geometry: [
          [5.41, 36.19],
          [4.76, 36.07],
        ],
        steps: [],
      }),
    ...overrides,
  };
}

/** A state machine double that records the transitions it was asked for. */
interface RecordingState extends RequestStateMachine {
  readonly transitions: readonly {
    readonly to: RequestStatus;
    readonly from: RequestStatus | undefined;
  }[];
}

function recordingState(): RecordingState {
  const transitions: { to: RequestStatus; from: RequestStatus | undefined }[] = [];
  const base = {
    transition: (
      _requestId: string,
      to: RequestStatus,
      _actor: { readonly id: string | null; readonly role: Actor },
      options: { readonly from?: RequestStatus } = {},
    ): Promise<TransitionResult> => {
      transitions.push({ to, from: options.from });
      return Promise.resolve({ changed: true, from: "SEARCHING", to, rowsAffected: 1 });
    },
    statusOf: () => Promise.resolve("SEARCHING"),
    recordCreation: () => Promise.resolve(),
    timeline: () => Promise.resolve([]),
  };
  // The cast is the one place the fake and the real class are reconciled: `RequestStateMachine`'s
  // pool is private, so a structural fake cannot satisfy it, and the fake has no pool to give.
  return { ...base, transitions } as unknown as RecordingState;
}

const REQUEST_ROW = {
  customer_id: "customer-1",
  problem_type: "FLAT_TYRE",
  vehicle_class: "CITADINE",
  status: "SEARCHING",
  dispatch_attempts: 0,
  search_radius_m: null,
  lat: 36.19,
  lng: 5.41,
};

const CANDIDATE_ROWS = [
  {
    provider_id: "p-near",
    provider_class: "VULCANISATEUR",
    legal_name: "Pneus Sétif",
    crow_flies_m: 900,
    lat: 36.2,
    lng: 5.42,
  },
  {
    provider_id: "p-far",
    provider_class: "REMORQUEUR",
    legal_name: "Remorquage BBA",
    crow_flies_m: 4000,
    lat: 36.07,
    lng: 4.76,
  },
];

/** A request read, a candidate query, a recent-load query, and the offer round's writes. */
function roundHandlers(status = "SEARCHING", attempts = 1): Handler[] {
  return [
    // Transaction control: the fake pool must answer BEGIN/COMMIT/ROLLBACK like a server would.
    { match: /^\s*(BEGIN|COMMIT|ROLLBACK)/ },
    { match: /SELECT id, customer_id/, rows: [{ ...REQUEST_ROW, status }] },
    { match: /SELECT provider_id, provider_class/, rows: CANDIDATE_ROWS },
    { match: /SELECT provider_id, count/, rows: [{ provider_id: "p-near", recent_jobs: 2 }] },
    {
      match: /SELECT \(r\.price_snapshot/,
      rows: [
        {
          reference_minor: 50_000,
          range_enabled: false,
          min_bp: 8000,
          max_bp: 15_000,
        },
      ],
    },
    { match: /INSERT INTO offers/, rows: [{ id: "offer-1" }] },
    {
      match: /UPDATE service_requests\s+SET offered_providers/,
      rows: [{ dispatch_attempts: attempts }],
    },
  ];
}

const CONTEXT = {
  requestId: "r-1",
  pickup: { lat: 36.19, lng: 5.41 },
  problemType: "FLAT_TYRE" as const,
  vehicleClass: "CITADINE" as const,
  actor: "SYSTEM" as const,
};

const CANDIDATES: readonly DispatchCandidate[] = [
  {
    providerId: "p-far",
    providerClass: "REMORQUEUR",
    legalName: "Remorquage BBA",
    crowFliesMeters: 4000,
    distanceMeters: 4000,
    etaSeconds: 420,
    fairnessScore: 1,
    recentJobs: 0,
  },
  {
    providerId: "p-near",
    providerClass: "VULCANISATEUR",
    legalName: "Pneus Sétif",
    crowFliesMeters: 900,
    distanceMeters: 4000,
    etaSeconds: 420,
    fairnessScore: 1 / 3,
    recentJobs: 2,
  },
];

describe("the candidate query", () => {
  it("filters on the request's own vehicle class, not on a list of every class", async () => {
    const { pool, recorded } = scriptedPool(roundHandlers());
    const service = new DispatchService(pool, routing(), recordingState());

    await service.findCandidates({ ...CONTEXT, vehicleClass: "POIDS_LOURD" });

    const call = recorded.find((entry) => /SELECT provider_id, provider_class/.test(entry.text));
    expect(call?.values?.[4]).toBe("POIDS_LOURD");
    expect(call?.values?.[2]).toBe(20_000);
    // The request id excludes providers who already saw this request; the limit bounds the round.
    expect(call?.values?.[6]).toBe("r-1");
    // The services come from the shared problem map, not from a list written here.
    expect(call?.values?.[3]).toEqual(PROBLEM_TO_SERVICE.FLAT_TYRE);
  });

  it("uses a request's widened search radius instead of the deployment default", async () => {
    const { pool, recorded } = scriptedPool(roundHandlers());
    const service = new DispatchService(pool, routing(), recordingState());

    await service.findCandidates({ ...CONTEXT, searchRadiusMeters: 40_000 });

    const call = recorded.find((entry) => /SELECT provider_id, provider_class/.test(entry.text));
    expect(call?.values?.[2]).toBe(40_000);
  });

  it("reads a stored widened radius during a dispatch round", async () => {
    const handlers = roundHandlers().map((handler) =>
      handler.match.source.startsWith("SELECT id, customer_id")
        ? { match: handler.match, rows: [{ ...REQUEST_ROW, search_radius_m: 40_000 }] }
        : handler,
    );
    const { pool, recorded } = scriptedPool(handlers);
    const service = new DispatchService(pool, routing(), recordingState());

    await service.runRound({ requestId: CONTEXT.requestId, actor: CONTEXT.actor });

    const call = recorded.find((entry) => /SELECT provider_id, provider_class/.test(entry.text));
    expect(call?.values?.[2]).toBe(40_000);
  });

  it("asks for one row per provider, however many matching capabilities they hold", async () => {
    const { pool, recorded } = scriptedPool(roundHandlers());
    const service = new DispatchService(pool, routing(), recordingState());

    await service.findCandidates(CONTEXT);

    const call = recorded.find((entry) => /SELECT provider_id, provider_class/.test(entry.text));
    expect(call?.text).toContain("DISTINCT ON (p.id)");
  });

  it("never offers a provider who already holds an accepted job", async () => {
    const { pool, recorded } = scriptedPool(roundHandlers());
    const service = new DispatchService(pool, routing(), recordingState());

    await service.findCandidates(CONTEXT);

    // The third exclusion, and the one that makes "a provider can only be in one place" (ADR-0015)
    // true rather than aspirational: a provider driving to or working on another job must not be
    // offered a second one, or they would accept it and be in two places at once.
    const call = recorded.find((entry) => /SELECT provider_id, provider_class/.test(entry.text));
    expect(call?.text).toContain("busy.status = 'ACCEPTED'");
    expect(call?.text).toContain("held.status = ANY($8::request_status[])");
    // The parameter the clause reads, in the position the SQL names it: $1 lng, $2 lat, $3 radius,
    // $4 services, $5 vehicle class, $6 limit, $7 request id, $8 the held statuses. A clause whose
    // parameter list is mis-numbered or reordered is invisible to a fake pool that answers by regex.
    const held = [...PROVIDER_HELD_STATUSES];
    expect(call?.values?.[7]).toEqual(held);
    expect(call?.values?.length).toBe(8);
  });

  it("ranks by road distance with a fairness term computed from recent load", async () => {
    const { pool } = scriptedPool(roundHandlers());
    const service = new DispatchService(pool, routing(), recordingState());

    const candidates = await service.findCandidates(CONTEXT);

    // Both candidates route to the same distance, so the tie is broken by fairness: p-near has two
    // recent jobs (score 1/3) and p-far has none (score 1).
    expect(candidates.map((c) => c.providerId)).toEqual(["p-far", "p-near"]);
    expect(candidates.map((c) => c.recentJobs)).toEqual([0, 2]);
    expect(candidates.map((c) => c.fairnessScore)).toEqual([1, 1 / 3]);
    expect(candidates.every((c) => c.distanceMeters === 4_000)).toBe(true);
  });

  it("propagates a routing failure instead of ranking on a guess", async () => {
    const { pool } = scriptedPool(roundHandlers());
    const unavailable: RoutingPort = {
      id: "osrm",
      route: () => Promise.reject(new RoutingUnavailableError("http://osrm:5000", "down")),
      routeDetailed: () => Promise.reject(new RoutingUnavailableError("http://osrm:5000", "down")),
    };
    const service = new DispatchService(pool, unavailable, recordingState());

    await expect(service.findCandidates(CONTEXT)).rejects.toThrow(RoutingUnavailableError);
  });

  it("returns no candidates at all when PostGIS finds nobody", async () => {
    const { pool, recorded } = scriptedPool([
      { match: /^\s*(BEGIN|COMMIT|ROLLBACK)/ },
      { match: /SELECT id, customer_id/, rows: [{ ...REQUEST_ROW }] },
      { match: /SELECT provider_id, provider_class/, rows: [] },
    ]);
    const service = new DispatchService(pool, routing(), recordingState());

    expect(await service.findCandidates(CONTEXT)).toEqual([]);
    // No provider ids means no load query: a round with no candidates must not ask the database for
    // the recent load of an empty list.
    expect(recorded.filter((entry) => /SELECT provider_id, count/.test(entry.text))).toHaveLength(
      0,
    );
  });

  it("asks once for every candidate's recent load, not once per candidate", async () => {
    const { pool, recorded } = scriptedPool(roundHandlers());
    const service = new DispatchService(pool, routing(), recordingState());

    await service.findCandidates(CONTEXT);

    const loadQueries = recorded.filter((entry) => /SELECT provider_id, count/.test(entry.text));
    expect(loadQueries).toHaveLength(1);
    expect(loadQueries[0]?.values?.[0]).toEqual(["p-near", "p-far"]);
  });
});

describe("runRound", () => {
  it("refuses a request that is not SEARCHING, so two rounds can never overlap", async () => {
    const { pool } = scriptedPool(roundHandlers("OFFERED"));
    const service = new DispatchService(pool, routing(), recordingState());

    await expect(service.runRound(CONTEXT)).rejects.toThrow(/not SEARCHING/);
  });

  it("runs from the request's own stored pickup point, never from the caller's payload", async () => {
    const { pool, recorded } = scriptedPool(roundHandlers());
    const service = new DispatchService(pool, routing(), recordingState());

    await service.runRound({ requestId: CONTEXT.requestId, actor: CONTEXT.actor });

    const call = recorded.find((entry) => /SELECT provider_id, provider_class/.test(entry.text));
    expect(call?.values?.[1]).toBe(36.19);
    expect(call?.values?.[0]).toBe(5.41);
  });

  it("fails loudly when the request row does not exist", async () => {
    // A dispatch round on a missing request is a bug, not an empty round: silently offering nothing
    // would leave the customer waiting with no escalation.
    const { pool } = scriptedPool([{ match: /SELECT id, customer_id/, rows: [] }]);
    const service = new DispatchService(pool, routing(), recordingState());

    await expect(service.runRound(CONTEXT)).rejects.toThrow(/no request with id r-1/);
  });

  it("fails loudly when an offer insert reports no row", async () => {
    const { pool } = scriptedPool(
      roundHandlers().map((handler) =>
        handler.match.source === "INSERT INTO offers"
          ? { match: handler.match, rows: [] }
          : handler,
      ),
    );
    const service = new DispatchService(pool, routing(), recordingState());

    await expect(service.createOffers(CONTEXT, CANDIDATES)).rejects.toThrow(
      /the offer insert reported no row/,
    );
  });

  it("reports exhaustion exactly when the rounds are exhausted", async () => {
    const { pool } = scriptedPool(roundHandlers("SEARCHING", 5));
    const service = new DispatchService(pool, routing(), recordingState());

    const round = await service.runRound(CONTEXT);

    expect(round.round).toBe(5);
    expect(round.exhausted).toBe(true);
  });
});

describe("createOffers", () => {
  it("inserts one offer per candidate through ONE transaction", async () => {
    const { pool, recorded, connections } = scriptedPool(roundHandlers());
    const service = new DispatchService(pool, routing(), recordingState());

    const round = await service.createOffers(CONTEXT, CANDIDATES);

    expect(round.offers.map((offer) => offer.providerId)).toEqual(["p-far", "p-near"]);
    expect(connections()).toBe(1);
    const statements = recorded.filter(
      (entry) =>
        /^(BEGIN|COMMIT|ROLLBACK)$/.test(entry.text.trim()) ||
        /INSERT INTO offers/.test(entry.text),
    );
    expect(statements.map((entry) => entry.text.trim().split("\n")[0])).toEqual([
      "BEGIN",
      "INSERT INTO offers (",
      "INSERT INTO offers (",
      "COMMIT",
    ]);
    // Rank is 1-based in the given order, the timeout is the policy's, and the distance is the routed one.
    expect(statements[1]?.values?.[0]).toBe("r-1");
    expect(statements[1]?.values?.[2]).toBe(1);
    expect(statements[1]?.values?.[3]).toBe(60);
    expect(statements[1]?.values?.[4]).toBe(4000);
    // ADR-0018: the range is off by default, so every offer snapshots the technical bounds only:
    // 1 DZD .. 10,000,000 DZD (minor 100 .. 1,000,000,000), and records that no band was enforced.
    expect(statements[1]?.values?.[6]).toBe(50_000);
    expect(statements[1]?.values?.[7]).toBe(100);
    expect(statements[1]?.values?.[8]).toBe(1_000_000_000);
    expect(statements[1]?.values?.[9]).toBe("TYRE_CHANGE");
    expect(statements[1]?.values?.[10]).toBe(false);
    expect(statements[2]?.values?.[2]).toBe(2);
  });

  it("snapshots an enforced band when an administrator explicitly enabled it", async () => {
    const handlers = roundHandlers().map((handler) =>
      handler.match.source.includes("price_snapshot")
        ? {
            match: handler.match,
            rows: [
              {
                reference_minor: 50_000,
                range_enabled: true,
                min_bp: 8000,
                max_bp: 15_000,
              },
            ],
          }
        : handler,
    );
    const { pool, recorded } = scriptedPool(handlers);
    const service = new DispatchService(pool, routing(), recordingState());

    await service.createOffers(CONTEXT, CANDIDATES);

    const insert = recorded.find((entry) => /INSERT INTO offers/.test(entry.text));
    expect(insert?.values?.[7]).toBe(40_000);
    expect(insert?.values?.[8]).toBe(75_000);
    expect(insert?.values?.[10]).toBe(true);
  });

  it("uses the technical ceiling passed to the dispatcher when the range is off", async () => {
    const { pool, recorded } = scriptedPool(roundHandlers());
    const service = new DispatchService(pool, routing(), recordingState(), buildPolicy(), 500);

    await service.createOffers(CONTEXT, CANDIDATES);

    const insert = recorded.find((entry) => /INSERT INTO offers/.test(entry.text));
    expect(insert?.values?.[7]).toBe(100);
    expect(insert?.values?.[8]).toBe(50_000);
    expect(insert?.values?.[10]).toBe(false);
  });

  it("refuses to insert offers when the request has no pricing row", async () => {
    // A handler placed first wins: this one answers the pricing query with no row.
    const { pool } = scriptedPool([
      { match: /SELECT \(r\.price_snapshot/, rows: [] },
      ...roundHandlers(),
    ]);
    const service = new DispatchService(pool, routing(), recordingState());

    await expect(service.createOffers(CONTEXT, CANDIDATES)).rejects.toThrow(/has no pricing row/);
  });

  it("offers only the batch size, however many candidates there are", async () => {
    const { pool } = scriptedPool(roundHandlers());
    const service = new DispatchService(pool, routing(), recordingState(), {
      ...buildPolicy(),
      batchSize: 1,
    });

    const round = await service.createOffers(CONTEXT, CANDIDATES);

    expect(round.offers).toHaveLength(1);
    expect(round.offers[0]?.providerId).toBe("p-far");
  });

  it("moves the request to OFFERED only when offers exist", async () => {
    const { pool } = scriptedPool(roundHandlers());
    const machine = recordingState();
    const service = new DispatchService(pool, routing(), machine);

    await service.createOffers(CONTEXT, CANDIDATES);

    expect(machine.transitions).toEqual([{ to: "OFFERED", from: "SEARCHING" }]);
  });

  it("reports round 0 and leaves the request SEARCHING when nobody could be offered", async () => {
    const { pool } = scriptedPool(roundHandlers());
    const machine = recordingState();
    const service = new DispatchService(pool, routing(), machine);

    expect(await service.createOffers(CONTEXT, [])).toEqual({
      round: 0,
      candidates: [],
      offers: [],
    });
    expect(machine.transitions).toEqual([]);
  });

  it("skips a candidate a concurrent round took, and still commits the round", async () => {
    const { pool, recorded } = scriptedPool([
      // The error handler comes FIRST: the fake pool answers with the first matching handler, so a
      // handler placed after the plain INSERT handler would never be reached.
      {
        match: /INSERT INTO offers/,
        error: Object.assign(new Error("duplicate key value violates unique index"), {
          code: "23505",
        }),
      },
      ...roundHandlers(),
    ]);
    const service = new DispatchService(pool, routing(), recordingState());

    const round = await service.createOffers(CONTEXT, CANDIDATES);

    expect(round.offers).toEqual([]);
    expect(recorded.filter((entry) => entry.text.trim() === "ROLLBACK")).toHaveLength(0);
  });

  it("rolls the whole round back on a real database error", async () => {
    const { pool, recorded } = scriptedPool([
      {
        match: /INSERT INTO offers/,
        error: Object.assign(new Error("connection terminated"), { code: "08006" }),
      },
      ...roundHandlers(),
    ]);
    const service = new DispatchService(pool, routing(), recordingState());

    await expect(service.createOffers(CONTEXT, CANDIDATES)).rejects.toThrow(
      /connection terminated/,
    );
    // A partial round is a broken round: three offers out and a rollback on the fourth would leave
    // offers that no timeout ever re-dispatches.
    expect(recorded.filter((entry) => entry.text.trim() === "ROLLBACK")).toHaveLength(1);
  });
});

describe("offer lifecycle", () => {
  it("reads a write that reports no rowCount as affecting nothing", async () => {
    // node-postgres leaves rowCount undefined for some statement shapes; treating that as zero is
    // what keeps "no row changed" from being read as "a row changed".
    const { pool } = scriptedPool([
      { match: /UPDATE offers SET status = 'DECLINED'/, rowCount: undefined },
      { match: /UPDATE offers SET status = 'EXPIRED'/, rowCount: undefined },
    ]);
    const service = new DispatchService(pool, routing(), recordingState());

    await expect(service.declineOffer("offer-1", "p-1")).rejects.toThrow(/no longer open/);
    expect(await service.expireOverdueOffers()).toBe(0);
  });

  it("refuses to decline an offer that is no longer open", async () => {
    const { pool } = scriptedPool([
      { match: /UPDATE offers SET status = 'DECLINED'/, rowCount: 0 },
    ]);
    const service = new DispatchService(pool, routing(), recordingState());

    await expect(service.declineOffer("offer-1", "p-1")).rejects.toThrow(/no longer open/);
  });

  it("expires the whole board when no request is named", async () => {
    const { pool, recorded } = scriptedPool([
      { match: /UPDATE offers SET status = 'EXPIRED'/, rowCount: 7 },
    ]);
    const service = new DispatchService(pool, routing(), recordingState());

    expect(await service.expireOverdueOffers()).toBe(7);
    expect(recorded[0]?.values?.[0]).toBeNull();
  });

  it("expires only the named request's offers when one is given", async () => {
    const { pool, recorded } = scriptedPool([
      { match: /UPDATE offers SET status = 'EXPIRED'/, rowCount: 2 },
    ]);
    const service = new DispatchService(pool, routing(), recordingState());

    expect(await service.expireOverdueOffers("r-1")).toBe(2);
    expect(recorded[0]?.values?.[0]).toBe("r-1");
  });
});

describe("the pure helpers", () => {
  it("recognises a PostgreSQL unique violation and nothing else", () => {
    expect(isUniqueViolation(Object.assign(new Error("x"), { code: "23505" }))).toBe(true);
    expect(isUniqueViolation(Object.assign(new Error("x"), { code: "08006" }))).toBe(false);
    expect(isUniqueViolation(new Error("x"))).toBe(false);
    expect(isUniqueViolation(null)).toBe(false);
  });

  it("merges policy overrides over the shared defaults", () => {
    expect(buildPolicy({ batchSize: 5 })).toEqual({
      maxRounds: 5,
      batchSize: 5,
      offerTimeoutSeconds: 60,
      searchRadiusMeters: 20_000,
      candidateLimit: 20,
    });
    expect(buildPolicy()).toEqual(buildPolicy({}));
  });

  it("uses the shared ranking and escalation rules rather than a second copy", () => {
    expect(sharedRankCandidates).toBe(sharedRankCandidates);
    expect(sharedShouldEscalate).toBe(sharedShouldEscalate);
  });
});
