/**
 * The auth endpoints (docs/API-DESIGN.md §2).
 *
 * Boundary rules, from AGENTS.md §2.7 ("every boundary validates input") and docs/API-DESIGN.md §1
 * ("Zod schema per handler; unknown fields are rejected, not stripped"):
 *
 *  - each handler parses its own body with a Zod schema and rejects unknown fields, so no route can
 *    be talked into accepting a field it does not declare;
 *  - a validation failure becomes a `ValidationError` whose message lists every problem at once,
 *    which the global RFC 7807 filter turns into a 400 with the stable `invalid_input` code;
 *  - the four routes are `@Public()` by nature: each is either a login entry point or a credential
 *    exchange. Marking them documents that intent for the day the guard becomes global, and stops a
 *    future `APP_GUARD` registration from locking the login endpoints behind the login endpoints.
 *
 * The response bodies are exactly what `openapi.yaml` documents; the parity test in
 * `packages/api-client` fails the build if the two drift apart.
 */

import { Body, Controller, HttpCode, Inject, Post, Req, Res } from "@nestjs/common";
import type { Request, Response } from "express";
import { z } from "zod";
import { ValidationError } from "@roadhelp/shared";
import { RateLimitedError } from "./auth.errors.js";
import { Public } from "./auth.guard.js";
import { AuthService } from "./auth.service.js";
import type { AuthSuccess, OtpRequestResult } from "./auth.service.js";
import type { RateLimitDecision } from "./rate-limit.store.js";

/** A phone number in any Algerian input form; the service normalises it (ADR-0007). */
const phoneField = z.string().trim().min(1).max(32);

/** `POST /v1/auth/otp/request` — `channel` defaults to SMS server-side, never client-side. */
const otpRequestSchema = z
  .object({
    phone: phoneField,
    channel: z.enum(["SMS", "EMAIL"]).optional(),
  })
  .strict();

/** `POST /v1/auth/otp/verify` — the code is exactly the 6 digits that were sent. */
const otpVerifySchema = z
  .object({
    phone: phoneField,
    code: z.string().regex(/^\d{6}$/, "code must be the 6 digits that were sent"),
    deviceName: z.string().trim().min(1).max(128).optional(),
  })
  .strict();

/** `POST /v1/auth/refresh` and `POST /v1/auth/logout` — the opaque rotating token. */
const refreshTokenSchema = z
  .object({
    refreshToken: z.string().min(1).max(512),
  })
  .strict();

@Controller("auth")
export class AuthController {
  // An explicit token, for the reason documented on AuthService's constructor: the test runner's
  // transform does not emit `design:paramtypes`, so a type-only parameter would resolve to
  // `undefined` under test.
  constructor(@Inject(AuthService) private readonly auth: AuthService) {}

  @Public()
  // Explicit, because Nest's Express adapter answers 201 for a bare POST: the spec documents 200
  // for every one of these exchanges (docs/API-DESIGN.md §2, openapi.yaml), and a "Created" status
  // for a login attempt that creates nothing would be a lie.
  @HttpCode(200)
  @Post("otp/request")
  async requestOtp(
    @Body() body: unknown,
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ): Promise<OtpRequestResult> {
    const input = parse(otpRequestSchema, body);
    try {
      const outcome = await this.auth.requestOtp({
        phone: input.phone,
        channel: input.channel,
        ip: clientIp(request),
      });
      applyRateLimitHeaders(response, outcome.rateLimit);
      // The code itself is NOT in this response — see auth.service.ts. `expiresInSeconds` is the
      // only timing a client needs to render the "resend" affordance.
      return outcome.result;
    } catch (error) {
      if (error instanceof RateLimitedError) {
        response.set("Retry-After", String(error.retryAfterSeconds));
      }
      throw error;
    }
  }

  @Public()
  @HttpCode(200)
  @Post("otp/verify")
  async verifyOtp(@Body() body: unknown): Promise<AuthSuccess> {
    const input = parse(otpVerifySchema, body);
    return this.auth.verifyOtp({
      phone: input.phone,
      code: input.code,
      deviceName: input.deviceName ?? null,
    });
  }

  @Public()
  @HttpCode(200)
  @Post("refresh")
  async refresh(@Body() body: unknown): Promise<AuthSuccess> {
    const input = parse(refreshTokenSchema, body);
    return this.auth.refresh({ refreshToken: input.refreshToken });
  }

  @Public()
  @HttpCode(204)
  @Post("logout")
  async logout(@Body() body: unknown): Promise<void> {
    const input = parse(refreshTokenSchema, body);
    await this.auth.logout({ refreshToken: input.refreshToken });
  }
}

/** Parse a body against its schema, collecting every problem into one `ValidationError`. */
function parse<T>(schema: z.ZodType<T>, body: unknown): T {
  const result = schema.safeParse(body);
  if (result.success) return result.data;
  const problems = result.error.issues
    .map((issue) => `${issue.path.join(".") || "body"}: ${issue.message}`)
    .join("; ");
  throw new ValidationError(`The request body is invalid (${problems})`);
}

/**
 * The caller's IP for the per-IP OTP budget.
 *
 * `main.ts` sets `trust proxy`, so `req.ip` is the address the TLS terminator reported; when the
 * connection is direct and no address is visible, the bucket is shared rather than absent — the
 * service already treats a missing IP as one shared bucket (fail closed).
 */
function clientIp(request: Request): string | null {
  return request.ip ?? null;
}

/** The rate-limit headers docs/API-DESIGN.md §1 promises on a successful request. */
function applyRateLimitHeaders(response: Response, decision: RateLimitDecision): void {
  response.set("X-RateLimit-Limit", String(decision.limit));
  response.set("X-RateLimit-Remaining", String(decision.remaining));
  // Seconds until the window resets, matching `Retry-After`'s unit so a client parses one format.
  response.set("X-RateLimit-Reset", String(decision.resetSeconds));
}
