import { describe, expect, it } from "vitest";
import type pg from "pg";
import { DomainError } from "@roadhelp/shared";
import { IdempotencyService } from "./idempotency.service.js";

/** A pool double whose lookup answers with a row (id + customer) or with nothing. */
function poolWithLookup(
  row: { id: string; customer_id: string } | null,
): pg.Pool & { readonly inserts: () => number } {
  const state = { inserts: 0 };
  const pool = {
    query: (text: string) => {
      if (/^SELECT id, customer_id FROM service_requests WHERE request_key/.test(text.trim())) {
        return Promise.resolve({
          rows: row === null ? [] : [row],
          rowCount: row === null ? 0 : 1,
        } as unknown as pg.QueryResult);
      }
      if (/INSERT INTO service_requests/.test(text)) {
        state.inserts += 1;
        return Promise.resolve({
          rows: [{ id: "created-1" }],
          rowCount: 1,
        } as unknown as pg.QueryResult);
      }
      return Promise.reject(new Error(`no handler for ${text.slice(0, 60)}`));
    },
  };
  return Object.assign(pool, { inserts: () => state.inserts }) as unknown as pg.Pool & {
    readonly inserts: () => number;
  };
}

describe("IdempotencyService", () => {
  it("runs the body once and reports creation", async () => {
    const service = new IdempotencyService(poolWithLookup(null));

    const outcome = await service.runOnce("key", () => Promise.resolve("new-id"));

    expect(outcome).toEqual({ created: true, value: "new-id" });
  });

  it("returns the existing id and does not run the body on a replay", async () => {
    const service = new IdempotencyService(
      poolWithLookup({ id: "existing-id", customer_id: "c-1" }),
    );
    let ran = 0;

    const outcome = await service.runOnce(
      "key",
      () => {
        ran += 1;
        return Promise.resolve("new-id");
      },
      "c-1",
    );

    expect(outcome).toEqual({ created: false, value: "existing-id" });
    expect(ran).toBe(0);
  });

  it("refuses an empty key rather than allowing an unkeyed duplicate", async () => {
    const service = new IdempotencyService(poolWithLookup(null));

    await expect(service.runOnce("", () => Promise.resolve("x"))).rejects.toThrow(
      /idempotency key is required/,
    );
  });

  it("refuses a key that belongs to a different customer", async () => {
    const service = new IdempotencyService(
      poolWithLookup({ id: "someone-elses", customer_id: "c-2" }),
    );

    // A guessed or leaked key must not become an oracle for another driver's request id.
    await expect(service.runOnce("key", () => Promise.resolve("new-id"), "c-1")).rejects.toThrow(
      DomainError,
    );
    await expect(service.runOnce("key", () => Promise.resolve("new-id"), "c-1")).rejects.toThrow(
      /belongs to another account/,
    );
  });

  it("treats a null id from the body as a legitimate outcome", async () => {
    const service = new IdempotencyService(poolWithLookup(null));

    expect(await service.runOnce("key", () => Promise.resolve(null))).toEqual({
      created: true,
      value: null,
    });
  });

  it("re-reads the winner when two retries race on the same key", async () => {
    // First call: nothing stored, and the body loses the unique race. Second call: the row is there,
    // so the replay is answered from the database rather than by running the body again.
    let inserts = 0;
    const failing = {
      query: (text: string) => {
        if (/^SELECT id, customer_id/.test(text.trim())) {
          return Promise.resolve({
            rows: inserts > 0 ? [{ id: "the-winner", customer_id: "c-1" }] : [],
            rowCount: inserts > 0 ? 1 : 0,
          } as unknown as pg.QueryResult);
        }
        if (/INSERT/.test(text)) {
          inserts += 1;
          return Promise.reject(
            Object.assign(new Error("duplicate key value violates unique index"), {
              code: "23505",
            }),
          );
        }
        return Promise.reject(new Error(`no handler for ${text.slice(0, 60)}`));
      },
    } as unknown as pg.Pool;
    const service = new IdempotencyService(failing);

    // The body is what performs the INSERT, exactly as the request route does: the service cannot
    // know how the row is created, only that a 23505 means somebody else created it first.
    const outcome = await service.runOnce(
      "key",
      () =>
        failing
          .query<{
            id: string;
          }>("INSERT INTO service_requests (request_key) VALUES ($1) RETURNING id", ["key"])
          .then((result) => String(result.rows[0]?.["id"] ?? null)),
      "c-1",
    );

    expect(outcome).toEqual({ created: false, value: "the-winner" });
  });

  it("fails loudly when a unique violation leaves no row to read", async () => {
    const pool = {
      query: (text: string) => {
        if (/^SELECT id, customer_id/.test(text.trim())) {
          return Promise.resolve({ rows: [], rowCount: 0 } as unknown as pg.QueryResult);
        }
        if (/INSERT/.test(text)) {
          return Promise.reject(
            Object.assign(new Error("duplicate key value violates unique index"), {
              code: "23505",
            }),
          );
        }
        return Promise.reject(new Error(`no handler for ${text.slice(0, 60)}`));
      },
    } as unknown as pg.Pool;
    const service = new IdempotencyService(pool);

    await expect(
      service.runOnce("key", () =>
        pool
          .query<{
            id: string;
          }>("INSERT INTO service_requests (request_key) VALUES ($1) RETURNING id", ["key"])
          .then((result) => String(result.rows[0]?.["id"] ?? null)),
      ),
    ).rejects.toThrow(/produced a unique violation but no row/);
  });

  it("re-raises an error that is not a unique violation", async () => {
    const pool = {
      query: (text: string) => {
        if (/^SELECT id, customer_id/.test(text.trim())) {
          return Promise.resolve({ rows: [], rowCount: 0 } as unknown as pg.QueryResult);
        }
        return Promise.reject(Object.assign(new Error("connection terminated"), { code: "08006" }));
      },
    } as unknown as pg.Pool;
    const service2 = new IdempotencyService(pool);
    await expect(
      service2.runOnce("key", () =>
        pool
          .query("INSERT INTO service_requests (request_key) VALUES ($1)", ["key"])
          .then((result: { rows: { id: string }[] }) => String(result.rows[0]?.id ?? null)),
      ),
    ).rejects.toThrow(/connection terminated/);
  });
});
