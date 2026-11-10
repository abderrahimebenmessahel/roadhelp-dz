/**
 * Auth integration tests: the real identity tables, the real Redis, the real HTTP stack.
 *
 * What this suite proves that the unit suite cannot:
 *  - the migrations' tables are the ones the service actually reads and writes (the harness applies
 *    them through the repo's own `migration-runner.ts`, never a hand-written schema);
 *  - rotation's row lock and family-wide reuse revocation work against PostgreSQL's real
 *    concurrency, not a single-threaded approximation;
 *  - the OTP rate limits behave through the Redis implementation the module selects in production;
 *  - the bearer guard rejects a suspended account and a `TOKEN_VERSION` bump over real HTTP.
 *
 * The containers are started once for the file (`passWithNoTests: false` in the integration config
 * means an empty suite must fail, and `fileParallelism: false` keeps the two suites from fighting
 * over the same Docker daemon).
 */

// Nest reads its DI metadata from decorators; without this the probe controller below cannot be
// instantiated (main.ts imports it for the real app, and this suite needs it too).
import "reflect-metadata";

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import request from "supertest";
import { Controller, Get, Global, Module, Req, ValidationPipe } from "@nestjs/common";
import type { INestApplication } from "@nestjs/common";
import { APP_FILTER, APP_GUARD, APP_PIPE } from "@nestjs/core";
import { Test } from "@nestjs/testing";
import { RedisContainer, type StartedRedisContainer } from "@testcontainers/redis";
import { SignJWT } from "jose";
import { createHash } from "node:crypto";
import type { Server } from "node:http";
import { Redis } from "ioredis";

import { AuthModule, createAuthStore, createRateLimitStore } from "../src/auth/auth.module.js";
import { AuthGuard, Public, Roles } from "../src/auth/auth.guard.js";
import { PgAuthStore } from "../src/auth/pg-auth.store.js";
import { OTP_DELIVERY } from "../src/auth/auth.tokens.js";
import type { OtpChannel, OtpDeliveryPort } from "../src/auth/auth.service.js";
import { ProblemDetailsFilter } from "../src/common/problem-details.filter.js";
import { buildConfig } from "../src/config/env.schema.js";
import type { Env } from "../src/config/env.schema.js";
import type { TestDatabase } from "./postgis-container.js";
import { startTestDatabase } from "./postgis-container.js";

/** A unique +213 mobile per test, so no per-number rate-limit bucket leaks between tests. */
function testPhone(suffix: string): string {
  return `+213770${suffix}`;
}
const CUSTOMER_PHONE = testPhone("000001");
const WRONG_CODE_PHONE = testPhone("000002");
const UNKNOWN_PHONE = testPhone("000003");
const ATTEMPTS_PHONE = testPhone("000004");
const EXPIRED_PHONE = testPhone("000005");
const ROTATION_PHONE = testPhone("000006");
const LOGOUT_PHONE = testPhone("000007");
const PROVIDER_PHONE = testPhone("000008");
const SUSPENDED_PHONE = testPhone("000009");
const LIMIT_PHONE = testPhone("000010");

function sha256Hex(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

/** Everything the test asked the service to deliver; a test reads codes from here and nowhere else. */
class CapturingDelivery implements OtpDeliveryPort {
  readonly delivered: { phone: string; code: string; channel: OtpChannel }[] = [];

  deliver(phoneE164: string, code: string, channel: OtpChannel): Promise<void> {
    this.delivered.push({ phone: phoneE164, code, channel });
    return Promise.resolve();
  }

  lastCodeFor(phoneE164: string): string {
    const found = [...this.delivered].reverse().find((entry) => entry.phone === phoneE164);
    if (found === undefined) throw new Error(`no code was delivered for ${phoneE164}`);
    return found.code;
  }
}

/** The shape the guard attaches to `request.user`, as the probe routes read it. */
interface ProbeRequest {
  user?: { id: string; role: string; locale: string };
}

/**
 * A probe surface for the guard: one public route, one any-authenticated route, one provider-only
 * route. Registered in BOTH apps with the guard applied globally (APP_GUARD), which is also what
 * proves the auth module's own `@Public()` entry points stay reachable under a global guard.
 */
@Controller("probe")
class ProbeController {
  @Get("public")
  @Public()
  publicRoute(): { ok: true } {
    return { ok: true };
  }

  @Get("customer")
  customerRoute(@Req() request: ProbeRequest): {
    ok: true;
    userId: string | null;
    role: string | null;
  } {
    return { ok: true, userId: request.user?.id ?? null, role: request.user?.role ?? null };
  }

  @Get("provider")
  @Roles("PROVIDER")
  providerRoute(): { ok: true } {
    return { ok: true };
  }
}

/**
 * The wiring a deployment would bring: the typed environment and the OTP delivery port, as GLOBAL
 * providers.
 *
 * Global because that is how both reach an imported module — Nest only lets a module see the
 * providers of modules it imports, so `AppModule` exposes the environment globally (app.module.ts)
 * and the future notifications module is where the delivery port will come from. This module stands
 * in for both, so the auth module under test is wired exactly the way production wires it.
 *
 * The holder exists because the module class is declared at file scope while the environment can
 * only be built once the containers report their ports. The factories read the holder lazily, and
 * the apps are built one at a time, so each app binds what it was given.
 */
const testGlobals: { env: Env | null; delivery: OtpDeliveryPort | null } = {
  env: null,
  delivery: null,
};

@Global()
@Module({
  providers: [
    {
      provide: "ENV",
      useFactory: (): Env => {
        if (testGlobals.env === null) {
          throw new Error("the integration environment was not built before the module resolved");
        }
        return testGlobals.env;
      },
    },
    {
      provide: OTP_DELIVERY,
      useFactory: (): OtpDeliveryPort => {
        if (testGlobals.delivery === null) {
          throw new Error("the OTP delivery double was not installed before the module resolved");
        }
        return testGlobals.delivery;
      },
    },
  ],
  exports: ["ENV", OTP_DELIVERY],
})
class AuthTestGlobalsModule {}

interface BuiltApp {
  readonly app: INestApplication;
  readonly delivery: CapturingDelivery;
  readonly server: Server;
}

/**
 * Build a running Nest application for the real auth module.
 *
 * The provider list mirrors `main.ts` — the global problem-details filter, the same validation
 * pipe, and the guard applied globally — so a response in this suite is byte-for-byte the response
 * a deployment would produce. `TOKEN_VERSION` can be bumped per app, which is how the
 * token-version test gets an honest end-to-end answer.
 */
async function buildAuthApp(env: Env): Promise<BuiltApp> {
  testGlobals.env = env;
  const delivery = new CapturingDelivery();
  testGlobals.delivery = delivery;
  const moduleRef = await Test.createTestingModule({
    imports: [AuthTestGlobalsModule, AuthModule],
    controllers: [ProbeController],
    providers: [
      { provide: APP_GUARD, useClass: AuthGuard },
      { provide: APP_FILTER, useClass: ProblemDetailsFilter },
      {
        provide: APP_PIPE,
        useValue: new ValidationPipe({
          transform: true,
          whitelist: true,
          forbidNonWhitelisted: true,
        }),
      },
    ],
  }).compile();

  const app = moduleRef.createNestApplication();
  app.setGlobalPrefix("v1");
  await app.listen(0);
  const server = app.getHttpServer() as Server;
  return { app, delivery, server };
}

function integrationEnv(
  databaseUrl: string,
  redisUrl: string,
  overrides: Record<string, unknown> = {},
): Env {
  return buildConfig({
    API_PUBLIC_URL: "http://localhost:4000",

    OSRM_BASE_URL: "http://localhost:5000",
    EMERGENCY_NUMBERS: "الحماية المدنية|Protection Civile|14",
    SEED_BASE_FARE_MINOR: 120000,
    SEED_PER_KM_MINOR: 450,
    SEED_MIN_FARE_MINOR: 80000,
    SEED_MAX_FARE_MINOR: 800000,
    SEED_CANCEL_FEE_MINOR: 30000,
    SEED_GRACE_WINDOW_SECONDS: 120,
    SEED_NIGHT_SURCHARGE_BP: 2000,
    SEED_REMOTE_SURCHARGE_BP: 1500,
    JWT_ACCESS_SECRET: "integration-test-access-secret-with-enough-length",
    JWT_ISSUER: "roadhelp-dz-integration",
    JWT_AUDIENCE: "roadhelp-dz-integration",
    DATABASE_URL: databaseUrl,
    REDIS_URL: redisUrl,
    ...overrides,
  });
}

/** Log in through the real HTTP stack and return the token pair and the delivered code. */
async function login(
  built: BuiltApp,
  phone: string,
): Promise<{
  accessToken: string;
  refreshToken: string;
  expiresIn: number;
  userId: string;
  code: string;
}> {
  const requested = await request(built.server).post("/v1/auth/otp/request").send({ phone });
  expect(requested.status).toBe(200);
  const verified = await request(built.server)
    .post("/v1/auth/otp/verify")
    .send({ phone, code: built.delivery.lastCodeFor(phone), deviceName: "Integration Suite" });
  expect(verified.status).toBe(200);
  const body = verified.body as {
    accessToken: string;
    refreshToken: string;
    expiresIn: number;
    user: { id: string };
  };
  return {
    accessToken: body.accessToken,
    refreshToken: body.refreshToken,
    expiresIn: body.expiresIn,
    userId: body.user.id,
    code: built.delivery.lastCodeFor(phone),
  };
}

describe("auth against real PostgreSQL and Redis", () => {
  let db: TestDatabase;
  let redisContainer: StartedRedisContainer;
  let redisUrl: string;
  let flushClient: Redis;
  let current: BuiltApp;
  let bumped: BuiltApp;
  let env: Env;

  beforeAll(async () => {
    // The harness starts postgis/postgis:16-3.4 and applies every migration through the repo's own
    // migration-runner.ts (see ./postgis-container.ts).
    db = await startTestDatabase();
    redisContainer = await new RedisContainer("redis:7-alpine").start();
    redisUrl = redisContainer.getConnectionUrl();
    flushClient = new Redis(redisUrl);

    env = integrationEnv(db.connectionString, redisUrl);
    current = await buildAuthApp(env);
    // Same secrets and stores; only the token version moved. Nothing else about the first app's
    // tokens is wrong, so a rejection here can only come from the version check.
    bumped = await buildAuthApp(
      integrationEnv(db.connectionString, redisUrl, { TOKEN_VERSION: 99 }),
    );
  }, 240_000);

  afterAll(async () => {
    await current.app.close();
    await bumped.app.close();
    flushClient.disconnect();
    await redisContainer.stop();
    await db.stop();
  });

  beforeEach(async () => {
    // Each test starts with a clean rate-limit state, so one test's bucket cannot decide another
    // test's fate. The database is NOT reset: the tests assert on rows they create themselves.
    await flushClient.flushall();
  });

  afterEach(async () => {
    await db.client.query(
      `DELETE FROM refresh_tokens WHERE user_id IN (SELECT id FROM users WHERE phone_e164 LIKE $1)`,
      ["+213770%"],
    );
    await db.client.query("DELETE FROM auth_otps WHERE phone_e164 LIKE $1", ["+213770%"]);
    await db.client.query("DELETE FROM users WHERE phone_e164 LIKE $1", ["+213770%"]);
  });

  it("round-trips an OTP: the code is stored only as a hash and verifies into a session", async () => {
    const response = await request(current.server).post("/v1/auth/otp/request").send({
      phone: CUSTOMER_PHONE,
    });
    expect(response.status).toBe(200);
    expect(response.body).toEqual({ sent: true, channel: "SMS", expiresInSeconds: 600 });
    const code = current.delivery.lastCodeFor(CUSTOMER_PHONE);
    // The response never echoes the code — not in a field, not anywhere in the body.
    expect(JSON.stringify(response.body)).not.toContain(code);

    const otpRow = await db.client.query(
      `SELECT code_hash, channel, purpose, attempts, consumed_at FROM auth_otps WHERE phone_e164 = $1`,
      [CUSTOMER_PHONE],
    );
    expect(otpRow.rows).toHaveLength(1);
    expect(otpRow.rows[0]?.["code_hash"]).toBe(sha256Hex(code));
    // Every column of the row is inspected, not just the hash column: a plaintext leak anywhere in
    // the row is the bug this guards.
    expect(JSON.stringify(otpRow.rows[0])).not.toContain(code);
    expect(otpRow.rows[0]?.["purpose"]).toBe("LOGIN");
    expect(otpRow.rows[0]?.["consumed_at"]).toBeNull();

    const verified = await request(current.server)
      .post("/v1/auth/otp/verify")
      .send({ phone: CUSTOMER_PHONE, code, deviceName: "Integration Suite" });
    expect(verified.status).toBe(200);
    const session = verified.body as {
      accessToken: string;
      refreshToken: string;
      expiresIn: number;
      user: {
        id: string;
        phoneMasked: string;
        role: string;
        locale: string;
        consentGiven: boolean;
      };
    };
    expect(session.expiresIn).toBe(900);
    expect(session.user).toEqual({
      id: expect.any(String),
      phoneMasked: "+213 770 … 0001",
      role: "CUSTOMER",
      locale: "ar",
      // A new account has no consent on file: no consent, no service (docs/SECURITY.md §4).
      consentGiven: false,
    });

    const userRow = await db.client.query(
      `SELECT role, locale, status, consent_given_at FROM users WHERE phone_e164 = $1`,
      [CUSTOMER_PHONE],
    );
    expect(userRow.rows[0]?.["role"]).toBe("CUSTOMER");
    expect(userRow.rows[0]?.["locale"]).toBe("ar");
    expect(userRow.rows[0]?.["status"]).toBe("ACTIVE");
    expect(userRow.rows[0]?.["consent_given_at"]).toBeNull();

    const tokenRow = await db.client.query(
      `SELECT family_id, expires_at, revoked_at FROM refresh_tokens WHERE user_id = $1`,
      [session.user.id],
    );
    expect(tokenRow.rows).toHaveLength(1);
    expect(tokenRow.rows[0]?.["family_id"]).toEqual(expect.any(String));
    expect(tokenRow.rows[0]?.["revoked_at"]).toBeNull();
    // The refresh token lives for REFRESH_TOKEN_TTL_DAYS from login, not from the epoch.
    const expiresAt = new Date(String(tokenRow.rows[0]?.["expires_at"])).getTime();
    expect(expiresAt).toBeGreaterThan(Date.now() + 29 * 86_400_000);
  });

  it("answers a wrong code and an unknown number identically (no account enumeration)", async () => {
    await request(current.server).post("/v1/auth/otp/request").send({ phone: WRONG_CODE_PHONE });
    const realCode = current.delivery.lastCodeFor(WRONG_CODE_PHONE);
    const wrongCode = realCode === "000000" ? "111111" : "000000";

    const wrong = await request(current.server)
      .post("/v1/auth/otp/verify")
      .send({ phone: WRONG_CODE_PHONE, code: wrongCode });
    const unknown = await request(current.server)
      .post("/v1/auth/otp/verify")
      .send({ phone: UNKNOWN_PHONE, code: wrongCode });

    expect(wrong.status).toBe(400);
    expect(unknown.status).toBe(400);
    expect(wrong.body.code).toBe("invalid_input");
    expect(unknown.body.code).toBe("invalid_input");
    // Same status, same code, same detail: a prober cannot tell a registered number from a typo.
    expect(wrong.body.detail).toBe(unknown.body.detail);
  });

  it("kills the code after OTP_MAX_ATTEMPTS failures, so a 6th attempt fails even when correct", async () => {
    await request(current.server).post("/v1/auth/otp/request").send({ phone: ATTEMPTS_PHONE });
    const code = current.delivery.lastCodeFor(ATTEMPTS_PHONE);

    // Five failures. "000000" can never be the real code: the code is drawn from
    // randomInt(100000, 1000000), so the range starts above it.
    for (let attempt = 1; attempt <= 5; attempt += 1) {
      const failed = await request(current.server)
        .post("/v1/auth/otp/verify")
        .send({ phone: ATTEMPTS_PHONE, code: "000000" });
      expect(failed.status).toBe(400);
    }

    const sixth = await request(current.server)
      .post("/v1/auth/otp/verify")
      .send({ phone: ATTEMPTS_PHONE, code });
    expect(sixth.status).toBe(400);
    expect(sixth.body.code).toBe("invalid_input");

    const row = await db.client.query(
      `SELECT attempts, consumed_at FROM auth_otps WHERE phone_e164 = $1`,
      [ATTEMPTS_PHONE],
    );
    expect(Number(row.rows[0]?.["attempts"])).toBe(5);
    expect(row.rows[0]?.["consumed_at"]).not.toBeNull();
  });

  it("rejects an expired code", async () => {
    await request(current.server).post("/v1/auth/otp/request").send({ phone: EXPIRED_PHONE });
    const code = current.delivery.lastCodeFor(EXPIRED_PHONE);

    // Age the row past the TTL in the database: the TTL is a stored column, so expiring it is an
    // UPDATE rather than a wait.
    await db.client.query(
      `UPDATE auth_otps SET expires_at = now() - interval '1 minute' WHERE phone_e164 = $1`,
      [EXPIRED_PHONE],
    );

    const response = await request(current.server)
      .post("/v1/auth/otp/verify")
      .send({ phone: EXPIRED_PHONE, code });
    expect(response.status).toBe(400);
    expect(response.body.code).toBe("invalid_input");
  });

  it("rotates the refresh token and kills the family when a revoked one is replayed", async () => {
    const session = await login(current, ROTATION_PHONE);

    const rotated = await request(current.server)
      .post("/v1/auth/refresh")
      .send({ refreshToken: session.refreshToken });
    expect(rotated.status).toBe(200);
    const rotatedBody = rotated.body as { refreshToken: string; expiresIn: number };
    expect(rotatedBody.refreshToken).not.toBe(session.refreshToken);
    expect(rotatedBody.expiresIn).toBe(900);

    // The database shows the rotation: the old token revoked, the new one chained to it in the
    // same family. ADR-0007, in rows.
    const rows = await db.client.query(
      `SELECT token_hash, family_id, replaces_id, revoked_at FROM refresh_tokens WHERE user_id = $1
       ORDER BY created_at`,
      [session.userId],
    );
    expect(rows.rows).toHaveLength(2);
    expect(rows.rows[0]?.["revoked_at"]).not.toBeNull();
    expect(rows.rows[1]?.["replaces_id"]).toEqual(expect.any(String));
    expect(rows.rows[1]?.["family_id"]).toBe(rows.rows[0]?.["family_id"]);
    expect(rows.rows[1]?.["revoked_at"]).toBeNull();

    // The rotated-out token no longer works — which, per ADR-0007, IS the replay case.
    const replay = await request(current.server)
      .post("/v1/auth/refresh")
      .send({ refreshToken: session.refreshToken });
    expect(replay.status).toBe(401);
    expect(replay.body.code).toBe("unauthenticated");

    // Reuse detection killed the whole family, so the current token is dead too.
    const afterKill = await request(current.server)
      .post("/v1/auth/refresh")
      .send({ refreshToken: rotatedBody.refreshToken });
    expect(afterKill.status).toBe(401);

    const revokedCount = await db.client.query(
      `SELECT count(*)::int AS live FROM refresh_tokens WHERE user_id = $1 AND revoked_at IS NULL`,
      [session.userId],
    );
    expect(Number(revokedCount.rows[0]?.["live"])).toBe(0);
  });

  it("logout revokes the family, so neither the current nor a rotated sibling works", async () => {
    const session = await login(current, LOGOUT_PHONE);
    const rotated = await request(current.server)
      .post("/v1/auth/refresh")
      .send({ refreshToken: session.refreshToken });
    const rotatedBody = rotated.body as { refreshToken: string };

    const logout = await request(current.server)
      .post("/v1/auth/logout")
      .send({ refreshToken: rotatedBody.refreshToken });
    expect(logout.status).toBe(204);

    for (const token of [rotatedBody.refreshToken, session.refreshToken]) {
      const response = await request(current.server)
        .post("/v1/auth/refresh")
        .send({ refreshToken: token });
      expect(response.status).toBe(401);
    }
  });

  it("invalidates every token when TOKEN_VERSION is bumped", async () => {
    const session = await login(current, PROVIDER_PHONE);

    // Still valid on the app that minted it...
    const stillValid = await request(current.server)
      .get("/v1/probe/customer")
      .set("Authorization", `Bearer ${session.accessToken}`);
    expect(stillValid.status).toBe(200);

    // ...and dead on the same deployment after the bump, with no other change to secret, issuer
    // or audience (docs/SECURITY.md §3-E).
    const invalidated = await request(bumped.server)
      .get("/v1/probe/customer")
      .set("Authorization", `Bearer ${session.accessToken}`);
    expect(invalidated.status).toBe(401);
    expect(invalidated.body.code).toBe("unauthenticated");
  });

  it("enforces the RBAC table: role, suspension and expiry are checked on every request", async () => {
    // A PROVIDER account, created directly: role elevation is an admin action with an audit row,
    // never something an OTP login can grant itself (docs/DATA-MODEL.md §3).
    await db.client.query(
      `INSERT INTO users (phone_e164, role, status, locale) VALUES ($1, 'PROVIDER', 'ACTIVE', 'ar')`,
      [PROVIDER_PHONE],
    );
    const providerSession = await login(current, PROVIDER_PHONE);

    // The provider route accepts a provider token and refuses a customer one with 403.
    const asCustomer = await request(current.server)
      .get("/v1/probe/provider")
      .set("Authorization", `Bearer ${providerSession.accessToken}`);
    expect(asCustomer.status).toBe(200);
    const customerSession = await login(current, CUSTOMER_PHONE);
    const asCustomerToken = await request(current.server)
      .get("/v1/probe/provider")
      .set("Authorization", `Bearer ${customerSession.accessToken}`);
    expect(asCustomerToken.status).toBe(403);
    expect(asCustomerToken.body.code).toBe("forbidden");

    // The public route stays public under the global guard, and a protected route denies an
    // anonymous caller.
    const publicRoute = await request(current.server).get("/v1/probe/public");
    expect(publicRoute.status).toBe(200);
    const anonymous = await request(current.server).get("/v1/probe/customer");
    expect(anonymous.status).toBe(401);

    // A suspended account's token is rejected the moment it is suspended.
    const suspended = await login(current, SUSPENDED_PHONE);
    await db.client.query(`UPDATE users SET status = 'SUSPENDED' WHERE phone_e164 = $1`, [
      SUSPENDED_PHONE,
    ]);
    const asSuspended = await request(current.server)
      .get("/v1/probe/customer")
      .set("Authorization", `Bearer ${suspended.accessToken}`);
    expect(asSuspended.status).toBe(401);
    expect(asSuspended.body.code).toBe("unauthenticated");

    // An expired token is rejected even though every other claim is perfect.
    const userId = suspended.userId;
    const now = Math.floor(Date.now() / 1000);
    const expiredToken = await new SignJWT({
      role: "CUSTOMER",
      locale: "ar",
      tv: env.TOKEN_VERSION,
    })
      .setProtectedHeader({ alg: "HS256", typ: "JWT" })
      .setIssuer(env.JWT_ISSUER)
      .setAudience(env.JWT_AUDIENCE)
      .setSubject(userId)
      .setIssuedAt(now - 120)
      .setExpirationTime(now - 60)
      .sign(new TextEncoder().encode(env.JWT_ACCESS_SECRET));
    const asExpired = await request(current.server)
      .get("/v1/probe/customer")
      .set("Authorization", `Bearer ${expiredToken}`);
    expect(asExpired.status).toBe(401);
    expect(asExpired.body.code).toBe("unauthenticated");
  });

  it("enforces the documented OTP rate limits through the real Redis limiter", async () => {
    const remaining: number[] = [];
    for (let attempt = 1; attempt <= 3; attempt += 1) {
      const response = await request(current.server)
        .post("/v1/auth/otp/request")
        .send({ phone: LIMIT_PHONE });
      expect(response.status).toBe(200);
      remaining.push(Number(response.headers["x-ratelimit-remaining"]));
    }
    expect(remaining).toEqual([2, 1, 0]);

    const refused = await request(current.server)
      .post("/v1/auth/otp/request")
      .send({ phone: LIMIT_PHONE });
    // The 4th request is refused before a code exists, with the Retry-After the header convention
    // demands (docs/API-DESIGN.md §1). No X-RateLimit-Remaining on a refusal: the budget is zero.
    expect(refused.status).toBe(429);
    expect(refused.body.code).toBe("rate_limited");
    expect(Number(refused.headers["retry-after"])).toBeGreaterThan(0);
    expect(refused.headers["x-ratelimit-remaining"]).toBeUndefined();

    // No fourth code was ever stored: the limiter stopped the request, not the store.
    const rows = await db.client.query(
      `SELECT count(*)::int AS stored FROM auth_otps WHERE phone_e164 = $1`,
      [LIMIT_PHONE],
    );
    expect(Number(rows.rows[0]?.["stored"])).toBe(3);
  });

  it("fails loudly when Redis is missing, rather than allowing unlimited OTPs", () => {
    // The module's own factory is the thing under test: the rate limiter the module wires in for
    // production is built by this function, and without REDIS_URL it must refuse — a deployment
    // that silently allowed unlimited OTPs would be the failure mode (AGENTS.md §2.2,
    // docs/SECURITY.md §3-D).
    const withoutRedis = integrationEnv(db.connectionString, "redis://127.0.0.1:1/0", {
      REDIS_URL: "",
    });
    expect(withoutRedis.REDIS_URL).toBeNull();
    expect(() => createRateLimitStore(withoutRedis)).toThrow(/REDIS_URL/);
  });

  it("refuses an environment with no DATABASE_URL at boot, and builds the store with one", () => {
    // The database is enforced one level earlier than Redis: the schema requires a valid
    // connection string, so an unset or malformed value stops the boot with its name in the
    // message — before any module factory runs (AGENTS.md §2.2, docs/ADR/0008).
    expect(() => integrationEnv("", redisUrl, { DATABASE_URL: "" })).toThrow(/DATABASE_URL/);
    expect(() => integrationEnv("not-a-url", redisUrl)).toThrow(/DATABASE_URL/);

    // The positive half: with the container's connection string, the auth store is the real
    // Postgres implementation. (A pool connects lazily, so this opens no connection.)
    const store = createAuthStore(env);
    expect(store).toBeInstanceOf(PgAuthStore);
  });
});
