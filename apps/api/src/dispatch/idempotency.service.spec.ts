import { describe, expect, it, vi } from "vitest";
import type pg from "pg";
import { IdempotencyService } from "./idempotency.service.js";

/** A pool double whose query answers for the idempotency lookups the service makes. */
function poolWith(existingId: string | null): pg.Pool {
  return {
    query: vi.fn(() => Promise.resolve({ rows: existingId === null ? [] : [{ id: existingId }] })),
  } as unknown as pg.Pool;
}

describe("IdempotencyService", () => {
  it("runs the body once and reports creation", async () => {
    const service = new IdempotencyService(poolWith(null));
    const outcome = await service.runOnce("key", () => Promise.resolve("new-id"));
    expect(outcome).toEqual({ created: true, value: "new-id" });
  });

  it("returns the existing id and does not run the body on a replay", async () => {
    const service = new IdempotencyService(poolWith("existing-id"));
    const body = vi.fn(() => Promise.resolve("new-id"));
    const outcome = await service.runOnce("key", body);
    expect(outcome).toEqual({ created: false, value: "existing-id" });
    expect(body).not.toHaveBeenCalled();
  });

  it("refuses an empty key", async () => {
    const service = new IdempotencyService(poolWith(null));
    await expect(service.runOnce("", () => Promise.resolve("x"))).rejects.toThrow(
      /idempotency key is required/,
    );
  });

  it("treats a null id from the body as a legitimate outcome", async () => {
    const service = new IdempotencyService(poolWith(null));
    const outcome = await service.runOnce("key", () => Promise.resolve(null));
    expect(outcome).toEqual({ created: true, value: null });
  });
});
