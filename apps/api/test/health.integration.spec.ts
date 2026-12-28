/**
 * The routes the RBAC guard must never close.
 *
 * The guard is registered globally (app.module.ts), which is the right default — a route that forgets
 * `@UseGuards` has no authorization — but it also means a route that forgets `@Public()` returns 401
 * to a load balancer and a container healthcheck. That is exactly what the Phase 2 security audit
 * caught: the guard worked perfectly and shut the front door, so both health routes and the pre-auth
 * diagnostic surface were unreachable while the stack reported itself dead.
 *
 * The whole module graph is compiled, the way `main.ts` compiles it, rather than a hand-built subset:
 * a smaller graph would reproduce a guard we chose, not the one that ships, and would not notice a
 * missing `@Public()` on a route added later.
 */

import { describe, expect, it } from "vitest";
import { RedisContainer, type StartedRedisContainer } from "@testcontainers/redis";
import { AppModule } from "../src/app.module.js";
import { buildConfig, type Env } from "../src/config/env.schema.js";
import { startTestDatabase } from "./postgis-container.js";
import { bodyOf, createApiTestApp } from "./nest-test-app.js";

/**
 * Redis, because AuthModule refuses to boot without it — and refusing is the correct behaviour: a
 * deployment whose rate limiter cannot start must fail at boot, not silently run with no limit.
 */
async function startRedis(): Promise<StartedRedisContainer> {
  return new RedisContainer("redis:7-alpine").start();
}

/** The environment the real module graph needs, including the queue's and the limiter's Redis. */
function appEnv(redis: StartedRedisContainer): Env {
  return buildConfig({
    NODE_ENV: "test",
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
    DOCUMENT_STORAGE: "memory",
    DATABASE_URL: "postgresql://roadhelp:unused@localhost:5432/unused",
    JWT_ACCESS_SECRET: "integration-test-only-not-a-secret",
    JWT_ISSUER: "roadhelp-dz-test",
    JWT_AUDIENCE: "roadhelp-dz-test",
    REDIS_URL: redis.getConnectionUrl(),
  });
}

/** One test's containers, so each route check starts from a clean stack. */
async function fixtures(): Promise<{
  readonly db: Awaited<ReturnType<typeof startTestDatabase>>;
  readonly redis: StartedRedisContainer;
}> {
  const [db, redis] = await Promise.all([startTestDatabase(), startRedis()]);
  return { db, redis };
}

describe("the public routes, with the RBAC guard registered globally", () => {
  it("answers health/live without an access token", async () => {
    const { db, redis } = await fixtures();
    try {
      const app = await createApiTestApp({
        moduleClass: AppModule,
        connectionString: db.connectionString,
        env: appEnv(redis),
      });
      try {
        const response = await app.anonymous().get("/v1/health/live");
        expect(response.status).toBe(200);
        expect(bodyOf<{ status: string }>(response).status).toBe("live");
      } finally {
        await app.close();
      }
    } finally {
      await db.stop();
      await redis.stop();
    }
  }, 240_000);

  it("answers health/ready without an access token", async () => {
    const { db, redis } = await fixtures();
    try {
      const app = await createApiTestApp({
        moduleClass: AppModule,
        connectionString: db.connectionString,
        env: appEnv(redis),
      });
      try {
        const response = await app.anonymous().get("/v1/health/ready");
        expect(response.status).toBe(200);
      } finally {
        await app.close();
      }
    } finally {
      await db.stop();
      await redis.stop();
    }
  }, 240_000);

  it("answers the pre-auth diagnostic surface without an access token", async () => {
    // A driver describing "my car will not start" before they have an account must not be sent to a
    // login screen: the diagnostic is the entry point, not an authenticated surface.
    const { db, redis } = await fixtures();
    try {
      const app = await createApiTestApp({
        moduleClass: AppModule,
        connectionString: db.connectionString,
        env: appEnv(redis),
      });
      try {
        const response = await app.anonymous().get("/v1/diagnostic/questions");
        expect(response.status).toBe(200);
      } finally {
        await app.close();
      }
    } finally {
      await db.stop();
      await redis.stop();
    }
  }, 240_000);

  it("answers an oversized JSON body with 413 payload_too_large, not a 500", async () => {
    // Regression (2026-12-28): the body-parser error for a body over Express's default 100 kb limit
    // is an http-errors object, not an HttpException, so the filter logged it as unhandled and
    // answered 500 internal_error. A client error must be a 4xx problem document.
    const { db, redis } = await fixtures();
    try {
      const app = await createApiTestApp({
        moduleClass: AppModule,
        connectionString: db.connectionString,
        env: appEnv(redis),
      });
      try {
        const oversized = JSON.stringify({ pad: "x".repeat(150 * 1024) });
        const response = await app
          .anonymous()
          .post("/v1/health/live")
          .set("content-type", "application/json")
          .send(oversized);
        expect(response.status).toBe(413);
        expect(bodyOf<{ status: number; code: string }>(response)).toMatchObject({
          status: 413,
          code: "payload_too_large",
        });
      } finally {
        await app.close();
      }
    } finally {
      await db.stop();
      await redis.stop();
    }
  }, 240_000);
});
