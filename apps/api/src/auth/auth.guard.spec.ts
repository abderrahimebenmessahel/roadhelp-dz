import { readCaller } from "../audit/caller.decorator.js";
import { describe, expect, it } from "vitest";
import { Controller, Get, type ExecutionContext } from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import { SignJWT } from "jose";
import { buildConfig } from "../config/env.schema.js";
import type { Env } from "../config/env.schema.js";
import { AuthGuard, Public, Roles, type GuardRequest } from "./auth.guard.js";
import type { AuthStore, UserRow } from "./auth.store.js";
import { TokenService } from "./token.service.js";

/**
 * The RBAC test table, from the auth brief and docs/SECURITY.md §3 (Spoofing, Elevation of
 * privilege):
 *
 *   a customer route rejects a provider token with 403
 *   a suspended user's token is rejected
 *   an expired token is rejected
 *   a bumped TOKEN_VERSION invalidates every token
 *
 * The guard is exercised against a REAL TokenService (jose, no I/O) and a store double, so the
 * tokens under test are minted and verified by the same code the application uses — a mocked
 * verifier would pass a test the real one fails.
 */

function makeEnv(overrides: Record<string, unknown> = {}): Env {
  return buildConfig({
    API_PUBLIC_URL: "http://localhost:4000",

    OSRM_BASE_URL: "http://localhost:5000",
    DATABASE_URL: "postgresql://roadhelp:test@localhost:5432/roadhelp_test",
    EMERGENCY_NUMBERS: "الحماية المدنية|Protection Civile|14",
    SEED_BASE_FARE_MINOR: 120000,
    SEED_PER_KM_MINOR: 450,
    SEED_MIN_FARE_MINOR: 80000,
    SEED_MAX_FARE_MINOR: 800000,
    SEED_CANCEL_FEE_MINOR: 30000,
    SEED_GRACE_WINDOW_SECONDS: 120,
    SEED_NIGHT_SURCHARGE_BP: 2000,
    SEED_REMOTE_SURCHARGE_BP: 1500,
    JWT_ACCESS_SECRET: "unit-test-access-secret-that-is-at-least-32-chars",
    JWT_ISSUER: "roadhelp-dz-test",
    JWT_AUDIENCE: "roadhelp-dz-test",
    ...overrides,
  });
}

/** A probe controller whose routes carry exactly the metadata combinations under test. */
@Controller("probe")
class ProbeController {
  @Get("provider-only")
  @Roles("PROVIDER")
  providerOnly(): boolean {
    return true;
  }

  @Get("any-role")
  anyRole(): boolean {
    return true;
  }

  @Get("open")
  @Public()
  openRoute(): boolean {
    return true;
  }
}

interface FakeStore extends AuthStore {
  users: Map<string, UserRow>;
  /** When set, the next lookup rejects, to model the database being unreachable. */
  failNext: boolean;
}

function makeStore(users: readonly UserRow[] = []): FakeStore {
  const byId = new Map<string, UserRow>(users.map((user) => [user.id, user]));
  // Plain `Promise.resolve` stubs rather than `async` methods: nothing here awaits, and the repo's
  // lint config rejects an async function with no await.
  const base: AuthStore = {
    findUserByPhone: () => Promise.resolve(null),
    findOrCreateUserByPhone: () => {
      throw new Error("not used by the guard");
    },
    findUserById: () => Promise.resolve(null),
    findActiveOtp: () => Promise.resolve(null),
    insertOtp: () => Promise.resolve(),
    recordFailedOtpAttempt: () => Promise.resolve(),
    consumeOtp: () => Promise.resolve(),
    insertRefreshToken: () => Promise.resolve({ id: "unused" }),
    findRefreshTokenByHash: () => Promise.resolve(null),
    revokeRefreshToken: () => Promise.resolve(),
    revokeFamily: () => Promise.resolve(),
    rotateRefreshToken: () => Promise.resolve({ status: "unknown" }),
  };
  const store: FakeStore = {
    ...base,
    users: byId,
    failNext: false,
    findUserById: (userId: string): Promise<UserRow | null> => {
      if (store.failNext) {
        store.failNext = false;
        return Promise.reject(new Error("connect ECONNREFUSED 127.0.0.1:5432"));
      }
      return Promise.resolve(byId.get(userId) ?? null);
    },
  };
  return store;
}

function user(overrides: Partial<UserRow> & { id: string }): UserRow {
  return {
    phone_e164: "+213555123456",
    role: "CUSTOMER",
    status: "ACTIVE",
    display_name: null,
    locale: "ar",
    consent_given_at: null,
    consent_version: null,
    ...overrides,
  };
}

/** Mint a token directly, so the tests can construct the cases jose's defaults refuse. */
async function craftToken(
  env: Env,
  claims: { sub: string; role: string; locale?: string; tv?: number },
  options: {
    issuedAt?: number;
    expiresInSeconds?: number;
    issuer?: string;
    audience?: string;
    secret?: string;
  } = {},
): Promise<string> {
  const issuedAt = options.issuedAt ?? Math.floor(Date.now() / 1000);
  return new SignJWT({
    role: claims.role,
    locale: claims.locale ?? "ar",
    tv: claims.tv ?? env.TOKEN_VERSION,
  })
    .setProtectedHeader({ alg: "HS256", typ: "JWT" })
    .setIssuer(options.issuer ?? env.JWT_ISSUER)
    .setAudience(options.audience ?? env.JWT_AUDIENCE)
    .setSubject(claims.sub)
    .setIssuedAt(issuedAt)
    .setExpirationTime(issuedAt + (options.expiresInSeconds ?? env.ACCESS_TOKEN_TTL_SECONDS))
    .sign(new TextEncoder().encode(options.secret ?? env.JWT_ACCESS_SECRET));
}

interface Harness {
  readonly guard: AuthGuard;
  readonly store: FakeStore;
  readonly env: Env;
}

function makeGuard(env: Env = makeEnv(), store: FakeStore = makeStore()): Harness {
  return { guard: new AuthGuard(new Reflector(), new TokenService(env), store), store, env };
}

/**
 * The probe routes under test, reached by name.
 *
 * A direct `ProbeController.prototype.anyRole` reference would detach the method from its object,
 * which the repo's lint config rejects — and, more importantly, `getHandler()` must return the very
 * function the `@Roles` / `@Public` decorators attached metadata to, so the lookup stays dynamic
 * and returns that exact function object.
 */
type ProbeRoute = "providerOnly" | "anyRole" | "openRoute";
const PROBE_PROTOTYPE = ProbeController.prototype as unknown as Record<string, () => unknown>;

function contextFor(route: ProbeRoute, request: GuardRequest): ExecutionContext {
  return {
    getHandler: () => PROBE_PROTOTYPE[route],
    getClass: () => ProbeController,
    switchToHttp: () => ({ getRequest: () => request }),
  } as unknown as ExecutionContext;
}

function bearerRequest(token: string | null): GuardRequest {
  return {
    headers: token === null ? {} : { authorization: `Bearer ${token}` },
  } as GuardRequest;
}

describe("AuthGuard", () => {
  const customer = user({ id: "user-customer" });
  const provider = user({ id: "user-provider", role: "PROVIDER" });

  it("lets a public route through without a token", async () => {
    const { guard } = makeGuard();
    await expect(guard.canActivate(contextFor("openRoute", bearerRequest(null)))).resolves.toBe(
      true,
    );
  });

  it("rejects a request with no Authorization header", async () => {
    const { guard } = makeGuard();
    await expect(guard.canActivate(contextFor("anyRole", bearerRequest(null)))).rejects.toThrow(
      /requires a bearer access token/,
    );
  });

  it("rejects a malformed Authorization header", async () => {
    const { guard } = makeGuard();
    const request = { headers: { authorization: "Basic dXNlcjpwYXNz" } } as GuardRequest;
    await expect(guard.canActivate(contextFor("anyRole", request))).rejects.toThrow(
      /requires a bearer access token/,
    );
  });

  it("rejects a token signed with the wrong secret", async () => {
    const env = makeEnv();
    const { guard } = makeGuard(env, makeStore([customer]));
    const forged = await craftToken(
      env,
      { sub: customer.id, role: "CUSTOMER" },
      { secret: "attacker-secret" },
    );
    await expect(guard.canActivate(contextFor("anyRole", bearerRequest(forged)))).rejects.toThrow(
      /invalid or has expired/,
    );
  });

  it("rejects a token minted for a different issuer or audience", async () => {
    const env = makeEnv();
    const { guard } = makeGuard(env, makeStore([customer]));
    const wrongIssuer = await craftToken(
      env,
      { sub: customer.id, role: "CUSTOMER" },
      { issuer: "evil-issuer" },
    );
    const wrongAudience = await craftToken(
      env,
      { sub: customer.id, role: "CUSTOMER" },
      { audience: "evil-audience" },
    );
    await expect(
      guard.canActivate(contextFor("anyRole", bearerRequest(wrongIssuer))),
    ).rejects.toThrow(/invalid or has expired/);
    await expect(
      guard.canActivate(contextFor("anyRole", bearerRequest(wrongAudience))),
    ).rejects.toThrow(/invalid or has expired/);
  });

  it("rejects an expired token even when it is otherwise valid", async () => {
    const env = makeEnv();
    const { guard } = makeGuard(env, makeStore([customer]));
    // Issued two minutes ago and expired one minute ago: every claim except the clock is perfect.
    const now = Math.floor(Date.now() / 1000);
    const expired = await craftToken(
      env,
      { sub: customer.id, role: "CUSTOMER" },
      { issuedAt: now - 120, expiresInSeconds: 60 },
    );
    await expect(guard.canActivate(contextFor("anyRole", bearerRequest(expired)))).rejects.toThrow(
      /invalid or has expired/,
    );
  });

  it("invalidates every token when TOKEN_VERSION is bumped", async () => {
    const oldEnv = makeEnv();
    const token = await craftToken(oldEnv, { sub: customer.id, role: "CUSTOMER" });
    // The deployment bump: same secret, new version. Nothing else about the token is wrong.
    const { guard } = makeGuard(makeEnv({ TOKEN_VERSION: 2 }), makeStore([customer]));
    await expect(guard.canActivate(contextFor("anyRole", bearerRequest(token)))).rejects.toThrow(
      /issued by a previous deployment/,
    );
  });

  it("a customer token is rejected with 403 on a provider-only route", async () => {
    const env = makeEnv();
    const { guard } = makeGuard(env, makeStore([customer]));
    const token = await craftToken(env, { sub: customer.id, role: "CUSTOMER" });

    const error = await guard
      .canActivate(contextFor("providerOnly", bearerRequest(token)))
      .catch((caught: unknown) => caught);
    expect((error as { code?: string }).code).toBe("forbidden");
  });

  it("a provider token passes the provider-only route and the principal is attached", async () => {
    const env = makeEnv();
    const { guard } = makeGuard(env, makeStore([provider]));
    // The token's claims say role PROVIDER, locale fr — but the principal is built from the
    // account ROW (locale ar), because the row is the source of truth and a role or locale change
    // must take effect on the next request, not at the next login.
    const token = await craftToken(env, { sub: provider.id, role: "PROVIDER", locale: "fr" });
    const request = bearerRequest(token);

    await expect(guard.canActivate(contextFor("providerOnly", request))).resolves.toBe(true);
    expect(request.user).toEqual({ userId: provider.id, role: "PROVIDER", locale: "ar" });

    // The regression this file exists for: `@CurrentCaller()` reads what `readCaller` can read. A
    // principal shaped `{ id, role }` made every authenticated write return 401 unauthenticated.
    expect(readCaller(request.user)).toEqual({ userId: provider.id, role: "PROVIDER" });
  });

  it("a route with no @Roles accepts any authenticated role", async () => {
    const env = makeEnv();
    const { guard } = makeGuard(env, makeStore([customer, provider]));
    for (const account of [customer, provider]) {
      const token = await craftToken(env, { sub: account.id, role: account.role });
      await expect(guard.canActivate(contextFor("anyRole", bearerRequest(token)))).resolves.toBe(
        true,
      );
    }
  });

  it("rejects the token of a suspended, deleted, or vanished account", async () => {
    const env = makeEnv();
    const suspended = user({ id: "user-suspended", status: "SUSPENDED" });
    const deleted = user({ id: "user-deleted", status: "DELETED" });
    const { guard } = makeGuard(env, makeStore([suspended, deleted]));

    for (const account of [suspended, deleted]) {
      const token = await craftToken(env, { sub: account.id, role: "CUSTOMER" });
      await expect(guard.canActivate(contextFor("anyRole", bearerRequest(token)))).rejects.toThrow(
        /no longer valid/,
      );
    }
    // A token whose subject no longer exists at all — the row was hard-deleted.
    const orphan = await craftToken(env, { sub: "user-vanished", role: "CUSTOMER" });
    await expect(guard.canActivate(contextFor("anyRole", bearerRequest(orphan)))).rejects.toThrow(
      /no longer valid/,
    );
  });

  it("fails closed with a 503 when the identity store is unreachable", async () => {
    const env = makeEnv();
    const store = makeStore([customer]);
    const { guard } = makeGuard(env, store);
    const token = await craftToken(env, { sub: customer.id, role: "CUSTOMER" });
    store.failNext = true;

    const error = await guard
      .canActivate(contextFor("anyRole", bearerRequest(token)))
      .catch((caught: unknown) => caught);
    // Not a 401: the denial is honest about WHY (an outage, not a bad credential), and a generic
    // 500 would hide that the identity path is what broke (docs/SECURITY.md §3-D).
    expect((error as { code?: string }).code).toBe("integration_unavailable");
  });

  it("rejects a token whose role claim this application does not know", async () => {
    const env = makeEnv();
    const { guard } = makeGuard(env, makeStore([customer]));
    // A role outside USER_ROLES must never grant anything, even though the signature is valid.
    const alien = await craftToken(env, { sub: customer.id, role: "SUPERUSER" });
    await expect(guard.canActivate(contextFor("anyRole", bearerRequest(alien)))).rejects.toThrow(
      /missing required claims|Unrecognised user role|invalid or has expired/,
    );
  });
});
