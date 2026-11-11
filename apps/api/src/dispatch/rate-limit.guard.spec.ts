/**
 * The rate-limit guard.
 *
 * The scenario that matters: a client that ignores the documented throttle (the audit found
 * `POST /v1/providers/me/location` performed a write and a socket emit on every call) must be refused
 * by the budget, not by politeness — and a rate-limit store that cannot answer must refuse rather
 * than allow.
 */

import { describe, expect, it } from "vitest";
import { Reflector } from "@nestjs/core";
import { HttpException, HttpStatus, type ExecutionContext } from "@nestjs/common";
import { RateLimit, RateLimitGuard } from "./rate-limit.guard.js";
import type { RateLimitDecision, RateLimitStore } from "../auth/rate-limit.store.js";
import { readCaller } from "../audit/caller.decorator.js";

/** A store double that answers with a fixed decision and records the keys it was asked about. */
function store(decision: RateLimitDecision): RateLimitStore & { readonly keys: readonly string[] } {
  const keys: string[] = [];
  return {
    keys,
    consume: (key: string, limit: number) => {
      keys.push(key);
      return Promise.resolve({ ...decision, limit, remaining: limit - 1 });
    },
  };
}

const ALLOWED: RateLimitDecision = {
  allowed: true,
  limit: 10,
  remaining: 9,
  resetSeconds: 60,
  retryAfterSeconds: 0,
};

const DENIED: RateLimitDecision = {
  allowed: false,
  limit: 10,
  remaining: 0,
  resetSeconds: 60,
  retryAfterSeconds: 42,
};

/** A request whose handler may carry the decorator, with or without a principal. */
function contextFor(handler: unknown, user?: unknown): ExecutionContext {
  return {
    getHandler: () => handler,
    switchToHttp: () => ({
      getRequest: () => ({ headers: {}, user }),
    }),
  } as unknown as ExecutionContext;
}

/** A handler carrying the rule, the way the decorator leaves it. */
function limitedHandler(): void {
  return;
}

// The decorator needs a target, a key and a descriptor to attach to; those are what Nest passes it
// at class-definition time, so the spec builds them the same way.
RateLimit(3, 60)({}, "limitedHandler", {
  value: limitedHandler,
} as unknown as TypedPropertyDescriptor<unknown>);

describe("RateLimitGuard", () => {
  it("allows a call inside its budget", async () => {
    const guard = new RateLimitGuard(store(ALLOWED), new Reflector());

    await expect(guard.canActivate(contextFor(limitedHandler))).resolves.toBe(true);
  });

  it("refuses a call past its budget with 429 and the retry hint", async () => {
    const guard = new RateLimitGuard(store(DENIED), new Reflector());

    const error = await guard
      .canActivate(contextFor(limitedHandler))
      .catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(HttpException);
    expect((error as HttpException).getStatus()).toBe(HttpStatus.TOO_MANY_REQUESTS);
    expect(JSON.stringify((error as HttpException).getResponse())).toContain("rate_limited");
    expect(JSON.stringify((error as HttpException).getResponse())).toContain("42");
  });

  it("ignores a route that declares no budget", async () => {
    const unlimited = (): void => undefined;
    const guard = new RateLimitGuard(store(ALLOWED), new Reflector());

    await expect(guard.canActivate(contextFor(unlimited))).resolves.toBe(true);
  });

  it("limits by caller, not by IP, so CGNAT neighbours do not share a budget", async () => {
    const limiter = store(ALLOWED);
    const guard = new RateLimitGuard(limiter, new Reflector());

    await guard.canActivate(contextFor(limitedHandler, { userId: "customer-1", role: "CUSTOMER" }));
    await guard.canActivate(contextFor(limitedHandler, { userId: "customer-2", role: "CUSTOMER" }));

    expect(limiter.keys).toEqual(["dispatch:customer-1", "dispatch:customer-2"]);
  });

  it("gives an unauthenticated caller its own budget rather than exempting it", async () => {
    const limiter = store(ALLOWED);
    const guard = new RateLimitGuard(limiter, new Reflector());

    await guard.canActivate(contextFor(limitedHandler, undefined));

    expect(limiter.keys).toEqual(["dispatch:anonymous"]);
  });

  it("refuses with 503 when the store cannot answer, rather than allowing unlimited traffic", async () => {
    const broken: RateLimitStore = {
      consume: () => Promise.reject(new Error("redis is down")),
    };
    const guard = new RateLimitGuard(broken, new Reflector());

    const error = await guard
      .canActivate(contextFor(limitedHandler))
      .catch((caught: unknown) => caught);
    expect((error as HttpException).getStatus()).toBe(HttpStatus.SERVICE_UNAVAILABLE);
  });

  it("reads a caller through the same extraction the audit log uses", () => {
    // The guard and @CurrentCaller() must agree about who is calling, or a route could be limited as
    // one identity and authorised as another.
    expect(readCaller({ userId: "u-1", role: "PROVIDER" })).toEqual({
      userId: "u-1",
      role: "PROVIDER",
    });
  });
});
