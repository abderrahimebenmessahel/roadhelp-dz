/**
 * The auth module (docs/ARCHITECTURE.md §3, module map: "auth — OTP login (+213), access tokens
 * (short-lived), rotating refresh tokens, RBAC guards").
 *
 * The module is the one place its environment contract is enforced: without `REDIS_URL` it throws
 * `IntegrationNotConfiguredError` at boot, never a silently unlimited-OTP deployment (AGENTS.md
 * §2.2, docs/SECURITY.md §3-D). `DATABASE_URL` is enforced one level earlier — the environment
 * schema requires it, so a deployment that lacks it never reaches this module.
 *
 * `OTP_DELIVERY` has no default, on purpose. How a code reaches a user — SMS gateway, email, or a
 * console print for local development — is the notifications module's concern (ADR-0008: adapters
 * sit behind ports selected by env), and a fake delivery here would be a fake success path. The
 * importing module (or a test) must supply an implementation; Nest fails the boot if it does not.
 * That is why this module is not yet imported by `AppModule`: the delivery adapter it would pair
 * with lands with the notifications module, and until then this module is exercised by its unit
 * and integration suites rather than left half-wired.
 */

import { Module } from "@nestjs/common";
import { Redis } from "ioredis";
import { IntegrationNotConfiguredError, systemClock } from "@roadhelp/shared";
import type { Env } from "../config/env.schema.js";
import { AuthController } from "./auth.controller.js";
import { AuthGuard } from "./auth.guard.js";
import { AuthService } from "./auth.service.js";
import type { AuthStore } from "./auth.store.js";
import { PgAuthStore } from "./pg-auth.store.js";
import type { RateLimitStore } from "./rate-limit.store.js";
import { RedisRateLimitStore } from "./redis-rate-limit.store.js";
import { TokenService } from "./token.service.js";
import { AUTH_STORE, CLOCK, RATE_LIMIT_STORE } from "./auth.tokens.js";

@Module({
  controllers: [AuthController],
  providers: [
    TokenService,
    {
      provide: AUTH_STORE,
      inject: ["ENV"],
      useFactory: (env: Env): AuthStore => createAuthStore(env),
    },
    {
      provide: RATE_LIMIT_STORE,
      inject: ["ENV"],
      useFactory: (env: Env): RateLimitStore => createRateLimitStore(env),
    },
    // The system clock in production; tests override this token with a frozen one.
    { provide: CLOCK, useValue: systemClock },
    AuthGuard,
    AuthService,
  ],
  // Exported so every later module can protect its routes with the same guard and issue sessions.
  exports: [AuthService, TokenService, AuthGuard, AUTH_STORE, RATE_LIMIT_STORE],
})
export class AuthModule {}

/**
 * Build the identity store.
 *
 * `DATABASE_URL` needs no guard here: the environment schema requires it as a `postgresql://` URL,
 * so a deployment without it fails at `buildConfig` — before any module factory runs — with the
 * variable named in the message (AGENTS.md §2.2). A runtime check would be unreachable code.
 */
export function createAuthStore(env: Env): AuthStore {
  return new PgAuthStore(env.DATABASE_URL);
}

/**
 * Build the rate limiter: Redis, or nothing.
 *
 * There is deliberately no in-memory fallback here — a per-process counter divides the OTP budget
 * by the instance count and is trivially bypassed by spreading requests across instances, so a
 * deployment without Redis gets a loud failure instead of that illusion (docs/SECURITY.md §3-D).
 */
export function createRateLimitStore(env: Env): RateLimitStore {
  if (env.REDIS_URL === null) {
    throw new IntegrationNotConfiguredError("redis-rate-limit", ["REDIS_URL"]);
  }
  return new RedisRateLimitStore(
    new Redis(env.REDIS_URL, {
      // Fail fast instead of queueing: a command parked in the offline queue is an unbounded wait
      // that would stall the request anyway, and "unavailable now" is the truthful answer.
      enableOfflineQueue: false,
      maxRetriesPerRequest: 1,
      connectionName: "roadhelp-auth-rate-limit",
    }),
  );
}
