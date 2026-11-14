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

/** What a request carries, the way Express hands it to a guard. */
interface RequestShape {
  readonly user?: unknown;
  readonly method?: string;
  readonly path?: string;
  readonly route?: { path?: string };
  readonly ip?: string;
  readonly socket?: { remoteAddress?: string };
}

/** A request whose handler may carry the decorator, with or without a principal. */
function contextFor(handler: unknown, request: RequestShape = {}): ExecutionContext {
  return contextForHeaders(handler, request, {});
}

/** The same, plus a response object that records the headers a guard sets. */
function contextForHeaders(
  handler: unknown,
  request: RequestShape,
  headers: Record<string, string>,
): ExecutionContext {
  return {
    getHandler: () => handler,
    switchToHttp: () => ({
      getRequest: () => ({ headers: {}, ...request }),
      getResponse: () => ({ setHeader: (name: string, value: string) => (headers[name] = value) }),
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

  it("announces the budget on the response the way docs/API-DESIGN.md §1 promises", async () => {
    // The contract names X-RateLimit-Limit/Remaining/Reset on every limited route; the guard set
    // none of them, so a partner following the published design had to parse a sentence. These
    // headers are the answer to "how much budget do I have left" without a round trip.
    //
    // The numbers are the RULE's (3 per minute here, from the decorator at the top of this file) —
    // what the store was asked for is what the client is told, so a header can never promise more
    // budget than the route actually grants.
    const headers: Record<string, string> = {};
    const guard = new RateLimitGuard(store(ALLOWED), new Reflector());

    await guard.canActivate(
      contextForHeaders(
        limitedHandler,
        { user: { userId: "customer-1", role: "CUSTOMER" } },
        headers,
      ),
    );

    expect(headers["X-RateLimit-Limit"]).toBe("3");
    expect(headers["X-RateLimit-Remaining"]).toBe("2");
    expect(headers["X-RateLimit-Reset"]).toBe("60");
  });

  it("sets Retry-After when it refuses, not only the body hint", async () => {
    const headers: Record<string, string> = {};
    const guard = new RateLimitGuard(store(DENIED), new Reflector());

    const error = await guard
      .canActivate(contextForHeaders(limitedHandler, {}, headers))
      .catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(HttpException);
    // The RFC's header, for a client that reads headers rather than problem documents. Never 0: a
    // "retry after 0 seconds" is an instruction to hammer the endpoint.
    expect(headers["Retry-After"]).toBe("42");
  });

  it("ignores a route that declares no budget", async () => {
    const unlimited = (): void => undefined;
    const guard = new RateLimitGuard(store(ALLOWED), new Reflector());

    await expect(guard.canActivate(contextFor(unlimited))).resolves.toBe(true);
  });

  it("limits by caller, not by IP, so CGNAT neighbours do not share a budget", async () => {
    const limiter = store(ALLOWED);
    const guard = new RateLimitGuard(limiter, new Reflector());

    // The two callers share an address and a route deliberately: what must distinguish them is the
    // caller, not the network they sit behind (Algeria's CGNAT puts half a city on one IP).
    const shared = { method: "POST", route: { path: "/requests" }, ip: "197.112.4.9" };
    await guard.canActivate(
      contextFor(limitedHandler, { ...shared, user: { userId: "customer-1", role: "CUSTOMER" } }),
    );
    await guard.canActivate(
      contextFor(limitedHandler, { ...shared, user: { userId: "customer-2", role: "CUSTOMER" } }),
    );

    // Two DIFFERENT keys for the same IP and the same route: the budget follows the caller.
    expect(limiter.keys).toEqual([
      "dispatch:customer-1:POST /requests:60",
      "dispatch:customer-2:POST /requests:60",
    ]);
  });

  it("gives each route its own budget, so reading cannot spend creating", async () => {
    // The regression: one bucket per caller meant every dispatch route shared it. Eleven cheap reads
    // (budget 120/min) consumed the single window `POST /requests` (10/min) was meant to have to
    // itself, so a driver polling a finished job could not open a new one — a limiter stricter than
    // any documented budget is still a defect (KL-29).
    const limiter = store(ALLOWED);
    const guard = new RateLimitGuard(limiter, new Reflector());
    const user = { userId: "customer-1", role: "CUSTOMER" };

    await guard.canActivate(
      contextFor(limitedHandler, { user, method: "GET", route: { path: "/requests/:id" } }),
    );
    await guard.canActivate(
      contextFor(limitedHandler, { user, method: "POST", route: { path: "/requests" } }),
    );

    expect(limiter.keys).toEqual([
      "dispatch:customer-1:GET /requests/:id:60",
      "dispatch:customer-1:POST /requests:60",
    ]);
  });

  it("budgets a public route by its address, because it has no caller to key on", async () => {
    // A PUBLIC route (the emergency numbers) has no authenticated user — a stranded driver may have
    // no account — so the socket address is the only stable identity there. It must still be
    // budgeted rather than exempted, and each address gets its own.
    const limiter = store(ALLOWED);
    const guard = new RateLimitGuard(limiter, new Reflector());

    await guard.canActivate(
      contextFor(limitedHandler, {
        method: "GET",
        route: { path: "/emergency-numbers" },
        ip: "41.97.2.1",
      }),
    );
    await guard.canActivate(
      contextFor(limitedHandler, {
        method: "GET",
        route: { path: "/emergency-numbers" },
        ip: "41.97.2.2",
      }),
    );

    expect(limiter.keys).toEqual([
      "dispatch:ip:41.97.2.1:GET /emergency-numbers:60",
      "dispatch:ip:41.97.2.2:GET /emergency-numbers:60",
    ]);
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
