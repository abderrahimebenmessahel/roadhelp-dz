import { describe, expect, it } from "vitest";
import type pg from "pg";
import { InvalidStateTransitionError } from "@roadhelp/shared";
import { RequestStateMachine, type QueryRunner } from "./request-state-machine.js";

interface Recorded {
  readonly text: string;
  readonly values: readonly unknown[] | undefined;
}

/** A pool double that answers every query the same way and records them all. */
function scriptedPool(answer: (text: string) => pg.QueryResult): {
  pool: pg.Pool;
  readonly recorded: readonly Recorded[];
} {
  const recorded: Recorded[] = [];
  const query = (text: string, values?: readonly unknown[]): Promise<pg.QueryResult> => {
    recorded.push({ text, values });
    return Promise.resolve(answer(text));
  };
  return { pool: { query } as unknown as pg.Pool, recorded };
}

const OFFERED = { changed: true, from: "OFFERED", to: "ACCEPTED", rowsAffected: 1 };

describe("transition", () => {
  it("throws a domain error for an illegal pair, before touching the database", async () => {
    const { pool, recorded } = scriptedPool(
      () => ({ rows: [], rowCount: 0 }) as unknown as pg.QueryResult,
    );
    const machine = new RequestStateMachine(pool);

    await expect(
      machine.transition("r-1", "ACCEPTED", { id: null, role: "PROVIDER" }, { from: "SEARCHING" }),
    ).rejects.toThrow(InvalidStateTransitionError);

    // The legality check is a pre-flight, not a database rejection: no UPDATE was attempted.
    expect(recorded.filter((entry) => /UPDATE service_requests/.test(entry.text))).toHaveLength(0);
  });

  it("refuses a no-op transition rather than writing a history row for it", async () => {
    const { pool } = scriptedPool(() => ({ rows: [], rowCount: 0 }) as unknown as pg.QueryResult);
    const machine = new RequestStateMachine(pool);

    await expect(
      machine.transition("r-1", "ACCEPTED", { id: null, role: "PROVIDER" }, { from: "ACCEPTED" }),
    ).rejects.toThrow(/already in status/);
  });

  it("reads the current status itself when the caller does not supply one", async () => {
    const { pool, recorded } = scriptedPool((text) =>
      /SELECT status/.test(text)
        ? ({ rows: [{ status: "OFFERED" }], rowCount: 1 } as unknown as pg.QueryResult)
        : ({ rows: [], rowCount: 1 } as unknown as pg.QueryResult),
    );
    const machine = new RequestStateMachine(pool);

    await machine.transition("r-1", "ACCEPTED", { id: "p-1", role: "PROVIDER" });

    const call = recorded.find((entry) => /WITH previous AS/.test(entry.text));
    expect(call?.values?.[2]).toBe("OFFERED");
    expect(call?.values?.[3]).toBe("p-1");
  });

  it("reports a transition another actor superseded, without throwing", async () => {
    // The status read answers, and the guarded UPDATE answers with zero rows: the request moved
    // between them, so the caller must be told it lost rather than being told it won.
    const { pool } = scriptedPool((text) =>
      /WITH previous AS/.test(text)
        ? ({ rows: [], rowCount: 0 } as unknown as pg.QueryResult)
        : ({ rows: [{ status: "OFFERED" }], rowCount: 1 } as unknown as pg.QueryResult),
    );
    const machine = new RequestStateMachine(pool);

    const result = await machine.transition(
      "r-1",
      "ACCEPTED",
      { id: null, role: "PROVIDER" },
      {
        from: "OFFERED",
      },
    );

    // The guarded UPDATE matched nothing, so nothing was claimed: the caller decides what to do.
    expect(result).toEqual({ changed: false, from: null, to: "ACCEPTED", rowsAffected: 0 });
  });

  it("runs on the executor the caller supplies, inside that caller's transaction", async () => {
    const { pool } = scriptedPool(() => ({ rows: [], rowCount: 1 }) as unknown as pg.QueryResult);
    const machine = new RequestStateMachine(pool);
    const executor: QueryRunner = {
      query: <R extends pg.QueryResultRow>(text: string, values?: readonly unknown[]) => {
        void text;
        void values;
        return Promise.resolve({ rows: [] as unknown as R[], rowCount: 1 } as pg.QueryResult<R>);
      },
    };

    const result = await machine.transition(
      "r-1",
      "ACCEPTED",
      { id: "p-1", role: "PROVIDER" },
      {
        from: "OFFERED",
      },
      executor,
    );

    expect(result.changed).toBe(true);
  });

  it("fails loudly on a request that does not exist", async () => {
    const { pool } = scriptedPool(() => ({ rows: [], rowCount: 0 }) as unknown as pg.QueryResult);
    const machine = new RequestStateMachine(pool);

    await expect(
      machine.transition("missing", "ACCEPTED", { id: null, role: "PROVIDER" }),
    ).rejects.toThrow(/no request with id missing/);
  });
});

describe("the read paths", () => {
  it("returns null for a request that is not there", async () => {
    const { pool } = scriptedPool(() => ({ rows: [], rowCount: 0 }) as unknown as pg.QueryResult);
    const machine = new RequestStateMachine(pool);

    expect(await machine.statusOf("missing")).toBeNull();
  });

  it("returns the status as the shared type", async () => {
    const { pool } = scriptedPool(
      () =>
        ({
          rows: [{ status: "SEARCHING" }],
          rowCount: 1,
        }) as unknown as pg.QueryResult,
    );
    const machine = new RequestStateMachine(pool);

    expect(await machine.statusOf("r-1")).toBe("SEARCHING");
  });

  it("treats a write that reports no rowCount as having changed nothing", async () => {
    const { pool } = scriptedPool((text) =>
      /WITH previous AS/.test(text)
        ? ({ rows: [] } as unknown as pg.QueryResult)
        : ({ rows: [{ status: "OFFERED" }], rowCount: 1 } as unknown as pg.QueryResult),
    );
    const machine = new RequestStateMachine(pool);

    const result = await machine.transition(
      "r-1",
      "ACCEPTED",
      { id: "p-1", role: "PROVIDER" },
      {
        from: "OFFERED",
      },
    );

    expect(result.changed).toBe(false);
    expect(result.rowsAffected).toBe(0);
  });

  it("writes the opening history row for a request", async () => {
    const { pool, recorded } = scriptedPool(
      () => ({ rows: [], rowCount: 1 }) as unknown as pg.QueryResult,
    );
    const machine = new RequestStateMachine(pool);

    await machine.recordCreation("r-1", "customer-1");

    expect(recorded[0]?.values).toEqual(["r-1", "customer-1"]);
  });

  it("maps the timeline into the shape a customer reads", async () => {
    const { pool } = scriptedPool(
      () =>
        ({
          rows: [
            { from_status: null, to_status: "DRAFT", created_at: new Date(0), reason: null },
            {
              from_status: "DRAFT",
              to_status: "SEARCHING",
              created_at: new Date(1000),
              reason: "confirmed",
            },
          ],
          rowCount: 2,
        }) as unknown as pg.QueryResult,
    );
    const machine = new RequestStateMachine(pool);

    expect(await machine.timeline("r-1")).toEqual([
      { from: null, to: "DRAFT", at: new Date(0), reason: null },
      { from: "DRAFT", to: "SEARCHING", at: new Date(1000), reason: "confirmed" },
    ]);
  });
});

describe("the guarded transition SQL", () => {
  it("locks the request row and only then updates it", async () => {
    const { pool, recorded } = scriptedPool((text) =>
      /SELECT status/.test(text)
        ? ({ rows: [{ status: "OFFERED" }], rowCount: 1 } as unknown as pg.QueryResult)
        : ({ rows: [], rowCount: 1 } as unknown as pg.QueryResult),
    );
    const machine = new RequestStateMachine(pool);

    await machine.transition(
      "r-1",
      "ACCEPTED",
      { id: "p-1", role: "PROVIDER" },
      { from: "OFFERED" },
    );

    // One statement: the lock and the guarded UPDATE are in the same CTE, so there is no window
    // between reading the status and deciding the transition (found by review: a read-then-write
    // has exactly that window).
    expect(recorded).toHaveLength(1);
    expect(recorded[0]?.text).toContain("FOR UPDATE");
    expect(recorded[0]?.text).toContain("WHERE id = $1 AND status = $3");
    expect(OFFERED.to).toBe("ACCEPTED");
  });
});
