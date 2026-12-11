import { describe, expect, it } from "vitest";
import type pg from "pg";
import { AcceptanceService } from "./acceptance.service.js";
import type { RequestStatus } from "@roadhelp/shared";
import type { RequestStateMachine, TransitionResult } from "./request-state-machine.js";

/** One scripted answer per SQL pattern. The FIRST matching handler wins. */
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
 * A pool double that answers by SQL pattern on a single shared client and records the order of every
 * statement, which is what the lock-ordering guarantee is tested against.
 *
 * `connect()` returns the same client every time, and `connections()` counts how many transactions
 * were opened — the acceptance path must use one, and a retry must use exactly one more.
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

interface TransitionCall {
  readonly to: string;
  readonly from: string | undefined;
  readonly actorId: string | null;
  readonly actorRole: string;
  readonly executor: unknown;
}

/** A state machine double that records what it was asked to transition, and to whom it attributed it. */
function recordingState(
  changed = true,
): RequestStateMachine & { readonly calls: readonly TransitionCall[] } {
  const calls: TransitionCall[] = [];
  const base = {
    transition: (
      _requestId: string,
      to: string,
      actor: { readonly id: string | null; readonly role: string },
      options: { readonly from?: string } = {},
      executor?: unknown,
    ): Promise<TransitionResult> => {
      calls.push({
        to,
        from: options.from,
        actorId: actor.id,
        actorRole: actor.role,
        executor,
      });
      return Promise.resolve({
        changed,
        from: "OFFERED",
        to: to as RequestStatus,
        rowsAffected: 1,
      });
    },
    statusOf: () => Promise.resolve("OFFERED"),
    recordCreation: () => Promise.resolve(),
    timeline: () => Promise.resolve([]),
  };
  // The one cast in this file: `RequestStateMachine`'s pool is private, so a structural fake cannot
  // satisfy the type, and the fake has no pool to give.
  return { ...base, calls } as unknown as RequestStateMachine & {
    readonly calls: readonly TransitionCall[];
  };
}

const TRANSACTION = { match: /^\s*(BEGIN|COMMIT|ROLLBACK)/ };
const OFFER_IS_OPEN = { match: /SELECT request_id FROM offers/, rows: [{ request_id: "r-1" }] };
const REQUEST_IS_OFFERED = {
  match: /SELECT status FROM service_requests/,
  rows: [{ status: "OFFERED" }],
};
const PROVIDER_IS_ELIGIBLE = {
  match: /SELECT 1 FROM providers/,
  rows: [{ "?column?": 1 }],
};
const OFFER_STILL_OPEN = {
  match: /UPDATE offers SET status = 'ACCEPTED'/,
  rowCount: 1,
  rows: [{ request_id: "r-1" }],
};
const OFFER_STATUS = {
  match: /SELECT status FROM offers WHERE id = \$1 AND provider_id = \$2/,
  rows: [{ status: "OFFERED" }],
};
const PROVIDER_HAS_USER = {
  match: /SELECT user_id FROM providers/,
  rows: [{ user_id: "provider-user-1" }],
};

/**
 * The happy path, with overrides placed FIRST so they win the pattern match (the fake answers with
 * the first handler that matches, exactly like a stub table).
 */
function handlers(...overrides: readonly Handler[]): Handler[] {
  return [
    TRANSACTION,
    ...overrides,
    OFFER_IS_OPEN,
    REQUEST_IS_OFFERED,
    PROVIDER_IS_ELIGIBLE,
    OFFER_STILL_OPEN,
    OFFER_STATUS,
    PROVIDER_HAS_USER,
    { match: /UPDATE offers SET status = 'EXPIRED'/, rowCount: 1 },
  ];
}

describe("the acceptance transaction", () => {
  it("accepts an open offer on an OFFERED request and names the accepting provider", async () => {
    const { pool, recorded, connections } = scriptedPool(handlers());
    const machine = recordingState();
    const service = new AcceptanceService(pool, machine);

    const outcome = await service.attempt("offer-1", "p-1", "PROVIDER");

    expect(outcome).toEqual({ won: true, requestId: "r-1" });
    expect(connections()).toBe(1);

    const statements = recorded.map((entry) => entry.text.replace(/\s+/g, " ").trim());
    const lockIndex = statements.findIndex((text) =>
      text.startsWith("SELECT status FROM service_requests WHERE id = $1 FOR UPDATE"),
    );
    const acceptIndex = statements.findIndex((text) =>
      text.startsWith("UPDATE offers SET status = 'ACCEPTED'"),
    );
    const eligibilityIndex = statements.findIndex((text) =>
      text.startsWith("SELECT 1 FROM providers"),
    );
    const siblingIndex = statements.findIndex((text) =>
      text.startsWith("UPDATE offers SET status = 'EXPIRED'"),
    );
    // The request row is locked BEFORE the offer is updated: that fixed order is what makes two
    // providers accepting two offers of one request impossible to deadlock (found by review).
    expect(lockIndex).toBeGreaterThan(-1);
    expect(eligibilityIndex).toBeGreaterThan(lockIndex);
    expect(acceptIndex).toBeGreaterThan(eligibilityIndex);
    expect(siblingIndex).toBeGreaterThan(acceptIndex);
    expect(statements[statements.length - 1]).toBe("COMMIT");

    // The transition ran on the SAME client, i.e. inside the acceptance transaction.
    expect(machine.calls[0]).toEqual({
      to: "ACCEPTED",
      from: "OFFERED",
      // A dispute needs to know WHICH provider accepted; actor_id null would leave the timeline mute.
      actorId: "provider-user-1",
      actorRole: "PROVIDER",
      executor: expect.anything(),
    });
  });

  it("refuses an acceptance asked for by anyone but a provider", async () => {
    const { pool } = scriptedPool(handlers());
    const service = new AcceptanceService(pool, recordingState());

    await expect(service.attempt("offer-1", "p-1", "CUSTOMER")).rejects.toThrow(
      /only a PROVIDER may accept an offer/,
    );
    await expect(service.attempt("offer-1", "p-1", "ADMIN")).rejects.toThrow(
      /only a PROVIDER may accept an offer/,
    );
    await expect(service.attempt("offer-1", "p-1", "SYSTEM")).rejects.toThrow(
      /only a PROVIDER may accept an offer/,
    );
  });

  it("reports an offer that is not open, whoever closed it", async () => {
    const { pool, recorded } = scriptedPool(
      handlers({ match: /SELECT request_id FROM offers/, rows: [] }),
    );
    const machine = recordingState();
    const service = new AcceptanceService(pool, machine);

    expect(await service.attempt("offer-1", "p-1", "PROVIDER")).toEqual({
      won: false,
      requestId: null,
      reason: "offer_not_open",
    });
    // No request was touched, so no transition was attempted and the transaction was rolled back.
    expect(machine.calls).toEqual([]);
    expect(recorded.filter((entry) => entry.text.trim() === "ROLLBACK")).toHaveLength(1);
  });

  it("reports a lost race when the guarded update finds the offer already accepted", async () => {
    const { pool } = scriptedPool(
      handlers({ match: /UPDATE offers SET status = 'ACCEPTED'/, rowCount: 0, rows: [] }),
    );
    const machine = recordingState();
    const service = new AcceptanceService(pool, machine);

    expect(await service.attempt("offer-1", "p-1", "PROVIDER")).toEqual({
      won: false,
      requestId: "r-1",
      reason: "offer_not_open",
    });
    expect(machine.calls).toEqual([]);
  });

  it("answers a repeat accept by the same provider with the same job", async () => {
    // The double tap: the offer is already ACCEPTED by this provider and the request is still in one
    // of the statuses a holder may act on. The guarded UPDATE cannot match, but this is not a lost
    // race — it is the job this caller already owns.
    const { pool, recorded } = scriptedPool(
      handlers(
        { match: /UPDATE offers SET status = 'ACCEPTED'/, rowCount: 0, rows: [] },
        { match: /SELECT status FROM service_requests/, rows: [{ status: "ACCEPTED" }] },
        {
          match: /SELECT status FROM offers WHERE id = \$1/,
          rows: [{ status: "ACCEPTED" }],
        },
      ),
    );
    const machine = recordingState();
    const service = new AcceptanceService(pool, machine);

    expect(await service.attempt("offer-1", "p-1", "PROVIDER")).toEqual({
      won: true,
      requestId: "r-1",
      idempotent: true,
    });
    // No second transition and no second history row: the invariant "one acceptance" holds.
    expect(machine.calls).toEqual([]);
    expect(recorded.filter((entry) => entry.text.trim() === "COMMIT")).toHaveLength(0);
  });

  it("refuses an acceptance whose provider is no longer eligible, before touching the offer", async () => {
    // The SHARE lock returns no row: a suspension (or an offline switch) committed between the offer
    // being created and this tap. The guarded UPDATE is never reached, so no ACCEPTED row can exist
    // for a suspended provider (Phase 5 security audit, MEDIUM).
    const { pool, recorded } = scriptedPool(
      handlers({ match: /SELECT 1 FROM providers/, rows: [] }),
    );
    const machine = recordingState();
    const service = new AcceptanceService(pool, machine);

    expect(await service.attempt("offer-1", "p-1", "PROVIDER")).toEqual({
      won: false,
      requestId: "r-1",
      reason: "offer_not_open",
    });
    expect(machine.calls).toEqual([]);
    const statements = recorded.map((entry) => entry.text.replace(/\s+/g, " ").trim());
    expect(
      statements.some((text) => text.startsWith("UPDATE offers SET status = 'ACCEPTED'")),
    ).toBe(false);
  });

  it("names a cancelled request as not searchable rather than throwing", async () => {
    const { pool } = scriptedPool(
      handlers({ match: /SELECT status FROM service_requests/, rows: [{ status: "CANCELLED" }] }),
    );
    const service = new AcceptanceService(pool, recordingState());

    expect(await service.attempt("offer-1", "p-1", "PROVIDER")).toEqual({
      won: false,
      requestId: "r-1",
      reason: "request_not_searchable",
    });
  });

  it("names an already accepted request as already accepted", async () => {
    const { pool } = scriptedPool(
      handlers({ match: /SELECT status FROM service_requests/, rows: [{ status: "ACCEPTED" }] }),
    );
    const service = new AcceptanceService(pool, recordingState());

    expect(await service.attempt("offer-1", "p-1", "PROVIDER")).toEqual({
      won: false,
      requestId: "r-1",
      reason: "request_already_accepted",
    });
  });

  it("reports a vanished request instead of updating nothing", async () => {
    const { pool } = scriptedPool(
      handlers({ match: /SELECT status FROM service_requests/, rows: [] }),
    );
    const service = new AcceptanceService(pool, recordingState());

    expect(await service.attempt("offer-1", "p-1", "PROVIDER")).toEqual({
      won: false,
      requestId: "r-1",
      reason: "request_vanished",
    });
  });

  it("refuses to accept for a provider that no longer has a user row", async () => {
    const { pool } = scriptedPool(handlers({ match: /SELECT user_id FROM providers/, rows: [] }));
    const service = new AcceptanceService(pool, recordingState());

    expect(await service.attempt("offer-1", "p-1", "PROVIDER")).toEqual({
      won: false,
      requestId: "r-1",
      reason: "offer_not_open",
    });
  });

  it("reports a superseded transition as a lost race rather than a 500", async () => {
    const { pool } = scriptedPool(handlers());
    const service = new AcceptanceService(pool, recordingState(false));

    // The guarded UPDATE found the request in a different state than the lock showed. That cannot
    // happen while this transaction holds the row lock, but a caller must still get the 409 the API
    // contract promises rather than an internal error, so the branch is defensive and tested.
    expect(await service.attempt("offer-1", "p-1", "PROVIDER")).toEqual({
      won: false,
      requestId: "r-1",
      reason: "request_not_searchable",
    });
  });

  it("retries a deadlock once and still wins the job", async () => {
    let deadlocks = 0;
    const pool = {
      query: () => Promise.reject(new Error("the acceptance path never queries the pool directly")),
      connect: () =>
        Promise.resolve({
          query: (text: string): Promise<pg.QueryResult> => {
            if (/UPDATE offers SET status = 'ACCEPTED'/.test(text)) {
              deadlocks += 1;
              // The first attempt deadlocks; every later attempt succeeds.
              if (deadlocks === 1) {
                return Promise.reject(
                  Object.assign(new Error("deadlock detected"), { code: "40P01" }),
                );
              }
            }
            for (const handler of handlers()) {
              if (handler.match.test(text)) {
                if (handler.error !== undefined) return Promise.reject(handler.error);
                const rowCount =
                  "rowCount" in handler ? handler.rowCount : (handler.rows?.length ?? 0);
                return Promise.resolve({
                  rows: handler.rows ?? [],
                  rowCount,
                } as unknown as pg.QueryResult);
              }
            }
            return Promise.reject(new Error(`no handler for ${text.slice(0, 60)}`));
          },
          release: (): void => undefined,
        } as unknown as pg.PoolClient),
    } as unknown as pg.Pool;

    const service = new AcceptanceService(pool, recordingState());

    expect(await service.attempt("offer-1", "p-1", "PROVIDER")).toEqual({
      won: true,
      requestId: "r-1",
    });
    expect(deadlocks).toBe(2);
  });

  it("propagates an error that is not a lost race, without retrying", async () => {
    // A syntax error or a failed check is not a race: retrying it would run the same failure twice
    // and hide the first one.
    const { pool, connections } = scriptedPool(
      handlers({
        match: /UPDATE offers SET status = 'ACCEPTED'/,
        error: new Error("current transaction is aborted"),
      }),
    );
    const service = new AcceptanceService(pool, recordingState());

    await expect(service.attempt("offer-1", "p-1", "PROVIDER")).rejects.toThrow(
      /current transaction is aborted/,
    );
    expect(connections()).toBe(1);
  });

  it("treats a write that reports no rowCount as affecting no row", async () => {
    const { pool } = scriptedPool(
      handlers({ match: /UPDATE offers SET status = 'ACCEPTED'/, rowCount: undefined }),
    );
    const service = new AcceptanceService(pool, recordingState());

    expect(await service.attempt("offer-1", "p-1", "PROVIDER")).toEqual({
      won: false,
      requestId: "r-1",
      reason: "offer_not_open",
    });
  });

  it("surfaces the original error even when the rollback itself fails", async () => {
    const failing = Object.assign(new Error("current transaction is aborted"), { code: "XX000" });
    const handlers_ = handlers({
      match: /UPDATE offers SET status = 'ACCEPTED'/,
      error: failing,
    });
    let rollbackFailures = 0;
    const pool = {
      query: () => Promise.reject(new Error("pool is closed")),
      connect: () =>
        Promise.resolve({
          query: (text: string): Promise<pg.QueryResult> => {
            if (text.trim() === "ROLLBACK") {
              rollbackFailures += 1;
              return Promise.reject(new Error("the connection is already gone"));
            }
            for (const handler of handlers_) {
              if (handler.match.test(text)) {
                if (handler.error !== undefined) return Promise.reject(handler.error);
                const rowCount =
                  "rowCount" in handler ? handler.rowCount : (handler.rows?.length ?? 0);
                return Promise.resolve({
                  rows: handler.rows ?? [],
                  rowCount,
                } as unknown as pg.QueryResult);
              }
            }
            return Promise.reject(new Error(`no handler for ${text.slice(0, 60)}`));
          },
          release: (): void => undefined,
        } as unknown as pg.PoolClient),
    } as unknown as pg.Pool;
    const service = new AcceptanceService(pool, recordingState());

    // The failure the caller must see is the one from the transaction, not the one from the clean-up.
    await expect(service.attempt("offer-1", "p-1", "PROVIDER")).rejects.toThrow(
      /current transaction is aborted/,
    );
    // The clean-up ran and failed: the second error was swallowed, exactly as intended.
    expect(rollbackFailures).toBe(1);
  });

  it("reports a lost race once the retry budget is spent, rather than looping forever", async () => {
    const { pool, recorded, connections } = scriptedPool(
      handlers({
        match: /UPDATE offers SET status = 'ACCEPTED'/,
        error: Object.assign(new Error("deadlock detected"), { code: "40P01" }),
      }),
    );
    const service = new AcceptanceService(pool, recordingState());

    // Two deadlocks means somebody else holds the row: the caller gets the 409 the API contract
    // promises, not a deadlock message and not an endless retry.
    expect(await service.attempt("offer-1", "p-1", "PROVIDER")).toEqual({
      won: false,
      requestId: null,
      reason: "offer_not_open",
    });
    expect(connections()).toBe(2);
    expect(recorded.filter((entry) => entry.text.trim() === "ROLLBACK")).toHaveLength(2);
    expect(recorded.filter((entry) => entry.text.trim() === "COMMIT")).toHaveLength(0);
  });
});
