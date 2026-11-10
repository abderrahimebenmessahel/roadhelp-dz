/**
 * The auth service: OTP login, rotating refresh tokens, logout (ADR-0007).
 *
 * The rules this file exists to enforce, each with its governing document:
 *
 *  - The code is stored hashed and never returns to the caller — not even in a "development"
 *    branch. Delivery is a port (`OtpDeliveryPort`); the console/SMS/email adapters are the
 *    notifications module's concern (docs/ARCHITECTURE.md §notifications, ADR-0008).
 *  - A wrong code and an unknown number fail identically: one message, one status, no account
 *    enumeration (docs/API-DESIGN.md §2, docs/SECURITY.md §3-I).
 *  - Rotation is one atomic store operation and reuse of a revoked token revokes the whole family
 *    (ADR-0007). Both are enforced in `PgAuthStore`, not here — a check in application code is not
 *    a concurrency guarantee.
 *  - A new user is created with `consent_given_at = null`: no consent, no service
 *    (docs/SECURITY.md §4, Law 18-07).
 *  - Redis or Postgres being unreachable fails the request with `integration_unavailable`, never
 *    a silent pass (docs/SECURITY.md §3-D, AGENTS.md §2.2).
 */

import { Inject, Injectable, Logger } from "@nestjs/common";
import { createHash, randomBytes, randomInt, randomUUID, timingSafeEqual } from "node:crypto";
import {
  DomainError,
  ValidationError,
  maskPhoneNumber,
  normalizeAlgerianPhone,
  type Clock,
  type Locale,
  type UserRole,
} from "@roadhelp/shared";
import type { Env } from "../config/env.schema.js";
import {
  AuthDependencyUnavailableError,
  RateLimitedError,
  UnauthenticatedError,
} from "./auth.errors.js";
import { isActiveUserStatus, parseLocale, parseUserRole } from "./auth.store.js";
import type { AuthStore, UserRow } from "./auth.store.js";
import { AUTH_STORE, CLOCK, OTP_DELIVERY, RATE_LIMIT_STORE } from "./auth.tokens.js";
import type { RateLimitDecision, RateLimitStore } from "./rate-limit.store.js";
import { TokenService } from "./token.service.js";

/** The delivery channel an OTP was sent on. Mirrors the `otp_channel` enum (DATA-MODEL §3). */
export type OtpChannel = "SMS" | "EMAIL";

/** The `otp_purpose` every login code is minted with. */
export const OTP_PURPOSE = "LOGIN";

/** The per-number OTP window from docs/API-DESIGN.md §2: 3 requests / 15 minutes. */
export const OTP_REQUEST_WINDOW_SECONDS = 15 * 60;
/** The per-IP window from docs/API-DESIGN.md §2: 20 requests / hour. */
export const OTP_IP_WINDOW_SECONDS = 60 * 60;

/**
 * How many codes' worth of verification attempts one phone number may burn per 15 minutes.
 *
 * Derived rather than configured on purpose. One code allows `OTP_MAX_ATTEMPTS` attempts; a user
 * who mistypes goes through a handful of codes before getting in, while an attacker brute-forcing
 * codes should be throttled after roughly one code's budget. Six codes' worth per window separates
 * the two. A wrong code grants nothing, so this cap is about volume, never correctness.
 */
export const VERIFY_WINDOW_CODE_BUDGET = 6;

/**
 * The single message every OTP-verification failure returns.
 *
 * A wrong code, an expired code, a dead code (attempt cap spent) and a number that never requested
 * one are indistinguishable to the client by design (docs/API-DESIGN.md §2: "unauthenticated is
 * never distinguished from forbidden on OTP entry points"; docs/SECURITY.md §3-I: "Enumeration of
 * phone numbers").
 */
export const OTP_FAILURE_MESSAGE = "The code is invalid or has expired.";

/** The one message every refresh failure returns, for the same reason. */
export const REFRESH_FAILURE_MESSAGE = "The session has expired. Please sign in again.";

/** How a login code reaches the user. Implemented by the notifications module (ADR-0008). */
export interface OtpDeliveryPort {
  deliver(phoneE164: string, code: string, channel: OtpChannel): Promise<void>;
}

export interface OtpRequestInput {
  readonly phone: string;
  // `| undefined` is required, not decorative: the repo compiles with
  // `exactOptionalPropertyTypes`, and a caller forwarding a Zod-optional field would otherwise
  // fail to typecheck against a bare optional property.
  readonly channel?: OtpChannel | undefined;
  /** The caller's IP, for the per-IP budget. Absent/empty is treated as a shared bucket. */
  readonly ip?: string | null;
}

export interface OtpVerifyInput {
  readonly phone: string;
  readonly code: string;
  readonly deviceName?: string | null;
}

export interface RefreshInput {
  readonly refreshToken: string;
}

/** `POST /v1/auth/otp/request` — the whole body, with the binding rate-limit bucket's counters. */
export interface OtpRequestOutcome {
  readonly result: OtpRequestResult;
  /** Header values for docs/API-DESIGN.md §1 (`X-RateLimit-*`). */
  readonly rateLimit: RateLimitDecision;
}

export interface OtpRequestResult {
  readonly sent: true;
  readonly channel: OtpChannel;
  readonly expiresInSeconds: number;
}

/**
 * The authenticated user, as clients see it.
 *
 * `phoneMasked` is the shared formatter's output — the full number never leaves the server in a
 * response body (docs/SECURITY.md §3-I). `consentGiven` is false for a brand-new account, which is
 * what gates every service endpoint behind the consent flow (docs/SECURITY.md §4).
 */
export interface PublicUser {
  readonly id: string;
  readonly phoneMasked: string;
  readonly role: UserRole;
  readonly locale: Locale;
  readonly consentGiven: boolean;
}

/** The body of `otp/verify` and `refresh`: exactly what openapi.yaml documents. */
export interface AuthSuccess {
  readonly accessToken: string;
  readonly refreshToken: string;
  readonly expiresIn: number;
  readonly user: PublicUser;
}

@Injectable()
export class AuthService {
  private readonly logger = new Logger(AuthService.name);

  constructor(
    @Inject(AUTH_STORE) private readonly store: AuthStore,
    @Inject(RATE_LIMIT_STORE) private readonly rateLimits: RateLimitStore,
    @Inject(OTP_DELIVERY) private readonly delivery: OtpDeliveryPort,
    // Every parameter carries an explicit token. That is not decoration: the repo's test runner
    // (vitest + esbuild) does not emit `design:paramtypes`, so a parameter identified only by its
    // TypeScript type would arrive as `undefined` under test — and a class-typed parameter is
    // exactly the kind that fails silently.
    @Inject(TokenService) private readonly tokens: TokenService,
    // The typed configuration is a global provider (app.module.ts exports it as "ENV"); injecting
    // it here keeps every environment read in one schema instead of scattered process.env calls.
    @Inject("ENV") private readonly env: Env,
    // Injected, not `systemClock` directly: time-based tests need a fake clock (DATA-MODEL §1).
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async requestOtp(input: OtpRequestInput): Promise<OtpRequestOutcome> {
    const phone = normalizeAlgerianPhone(input.phone);
    if (phone === null) {
      throw new ValidationError(
        `"${input.phone}" is not a valid Algerian phone number. Use +213XXXXXXXXX or 0XXXXXXXXX.`,
      );
    }

    // Per-number first: the phone number is the identity (ADR-0007), so it is the bucket that
    // decides whether a number can be SMS-bombed (docs/SECURITY.md §3-D).
    const perNumber = await this.consumeBudget(
      `otp:number:${phone}`,
      this.env.OTP_MAX_PER_NUMBER_PER_15MIN,
      OTP_REQUEST_WINDOW_SECONDS,
      "Too many code requests for this phone number.",
    );
    // Then per-IP. A caller with no IP shares one bucket with every other such caller rather than
    // getting an unlimited one — fail closed (AGENTS.md §2.8).
    const ipBucket =
      input.ip === null || input.ip === undefined || input.ip.length === 0 ? "no-ip" : input.ip;
    await this.consumeBudget(
      `otp:ip:${ipBucket}`,
      this.env.OTP_MAX_PER_IP_PER_HOUR,
      OTP_IP_WINDOW_SECONDS,
      "Too many code requests from this network.",
    );

    // randomInt's upper bound is exclusive, so 100000..999999 comes from 100000..1000000; writing
    // 999999 as the bound would silently never generate that code and shrink the space by one.
    const code = String(randomInt(100000, 1_000_000));
    const expiresAt = new Date(this.clock.now().getTime() + this.env.OTP_TTL_SECONDS * 1000);

    await this.store.insertOtp({
      phoneE164: phone,
      codeHash: sha256Hex(code),
      channel: input.channel ?? "SMS",
      purpose: OTP_PURPOSE,
      expiresAt,
    });
    // The code leaves the process exactly once, through the delivery adapter. It is never echoed
    // back to the caller — not even in a development branch (docs/SECURITY.md §3, guessing an OTP).
    await this.delivery.deliver(phone, code, input.channel ?? "SMS");

    this.logger.debug(`login code for ${maskPhoneNumber(phone)} stored hashed and dispatched`);
    return {
      result: {
        sent: true,
        channel: input.channel ?? "SMS",
        expiresInSeconds: this.env.OTP_TTL_SECONDS,
      },
      rateLimit: perNumber,
    };
  }

  async verifyOtp(input: OtpVerifyInput): Promise<AuthSuccess> {
    const phone = normalizeAlgerianPhone(input.phone);
    if (phone === null) {
      // An unparseable number behaves exactly like a wrong code: same message, no enumeration.
      throw new ValidationError(OTP_FAILURE_MESSAGE);
    }

    // Verification attempts are rate-limited per phone too, so a stolen code cannot be brute-forced
    // across successive code generations within the window (docs/API-DESIGN.md §2).
    await this.consumeBudget(
      `otp:verify:${phone}`,
      this.env.OTP_MAX_ATTEMPTS * VERIFY_WINDOW_CODE_BUDGET,
      OTP_REQUEST_WINDOW_SECONDS,
      "Too many verification attempts for this phone number.",
    );

    const now = this.clock.now();
    const otp = await this.store.findActiveOtp(phone, now);
    if (otp === null) {
      throw new ValidationError(OTP_FAILURE_MESSAGE);
    }
    if (!codesMatch(input.code, otp.code_hash)) {
      // Counting the failure also kills the code at the cap, so the 6th attempt — even with the
      // right code — finds nothing live (docs/SECURITY.md §3, guessing an OTP).
      await this.store.recordFailedOtpAttempt(otp.id, this.env.OTP_MAX_ATTEMPTS);
      this.logger.debug(`failed verification for ${maskPhoneNumber(phone)}`);
      throw new ValidationError(OTP_FAILURE_MESSAGE);
    }

    await this.store.consumeOtp(otp.id, now);
    // Found or created here: the phone number IS the account (ADR-0007). A new user has
    // `consent_given_at = null`, so `user.consentGiven` comes back false and the consent flow in
    // the users module is what turns it true (docs/SECURITY.md §4).
    const user = await this.store.findOrCreateUserByPhone(phone);
    if (input.deviceName !== null && input.deviceName !== undefined) {
      // `refresh_tokens` has no device column yet (docs/DATA-MODEL.md §3). The field is accepted to
      // keep the API contract stable; it is logged at debug until the follow-up migration lands.
      this.logger.debug(`session for user ${user.id} opened on device "${input.deviceName}"`);
    }
    this.logger.log(`account ${user.id} signed in by OTP`);

    const refreshToken = newRefreshToken();
    await this.store.insertRefreshToken({
      userId: user.id,
      tokenHash: sha256Hex(refreshToken),
      // A fresh login is a fresh family; rotation keeps the family, reuse detection kills it.
      familyId: randomUUID(),
      replacesId: null,
      expiresAt: refreshExpiry(this.env, this.clock),
    });
    return this.sessionFor(user, refreshToken);
  }

  async refresh(input: RefreshInput): Promise<AuthSuccess> {
    const now = this.clock.now();
    // The replacement token exists before the rotation attempt: the plaintext is only ever known
    // to this process, so the store receives (and can only store) its hash.
    const refreshToken = newRefreshToken();
    const outcome = await this.store.rotateRefreshToken({
      oldTokenHash: sha256Hex(input.refreshToken),
      newTokenHash: sha256Hex(refreshToken),
      newTokenExpiresAt: refreshExpiry(this.env, this.clock),
      now,
    });
    if (outcome.status !== "rotated") {
      // Unknown, expired and reused all land here on purpose. The caller knows it sent a token, so
      // a distinction would buy it nothing — and for a replayed token, telling the prober that the
      // token "worked once" is the last thing this API should do.
      throw new UnauthenticatedError(REFRESH_FAILURE_MESSAGE);
    }

    const user = await this.store.findUserById(outcome.userId);
    // A deleted or suspended account's tokens must not work — including a freshly rotated one.
    // (A hard-deleted user's tokens are gone with the CASCADE; this covers the soft statuses.)
    if (user === null || !isActiveUserStatus(user.status)) {
      throw new UnauthenticatedError(
        "This account cannot sign in at the moment. Please contact support.",
      );
    }
    this.logger.debug(`refresh token rotated for user ${user.id}`);
    return this.sessionFor(user, refreshToken);
  }

  /**
   * Revoke the family the presented token belongs to.
   *
   * Idempotent by design: a token this deployment never knew changes nothing, and answering
   * differently would confirm to a prober that a token was real. A known token kills its whole
   * family — not just itself — because a family is one login session, and a logout that leaves a
   * rotated sibling alive is not a logout.
   */
  async logout(input: RefreshInput): Promise<void> {
    const row = await this.store.findRefreshTokenByHash(sha256Hex(input.refreshToken));
    if (row === null) return;
    await this.store.revokeFamily(row.family_id, this.clock.now());
    this.logger.debug(`session family ${row.family_id} revoked by logout`);
  }

  /** Mint the access token and wrap the (already generated) refresh token with the user view. */
  private async sessionFor(user: UserRow, refreshToken: string): Promise<AuthSuccess> {
    const role = parseUserRole(user.role);
    const locale = parseLocale(user.locale);
    const access = await this.tokens.signAccessToken({ sub: user.id, role, locale });
    return {
      accessToken: access.token,
      refreshToken,
      expiresIn: access.expiresIn,
      user: {
        id: user.id,
        phoneMasked: maskPhoneNumber(user.phone_e164),
        role,
        locale,
        consentGiven: user.consent_given_at !== null,
      },
    };
  }

  /**
   * Consume one unit of a rate-limit budget, translating any store failure into a 503.
   *
   * The translation matters: an ioredis connection error is an infrastructure failure, and letting
   * it surface as a generic 500 would hide that the OTP path was the thing that broke. The Redis
   * store already fails closed on its own; this catches the failures that happen before a command
   * can be built.
   */
  private async consumeBudget(
    key: string,
    limit: number,
    windowSeconds: number,
    limitMessage: string,
  ): Promise<RateLimitDecision> {
    let decision: RateLimitDecision;
    try {
      decision = await this.rateLimits.consume(key, limit, windowSeconds);
    } catch (error) {
      if (error instanceof DomainError) throw error;
      this.logger.error(
        `rate-limit store failed for ${key}: ${error instanceof Error ? error.message : String(error)}`,
      );
      throw new AuthDependencyUnavailableError("redis (rate limiting)");
    }
    if (!decision.allowed) {
      // The retry hint comes from the store's window, so a client can honour `Retry-After` exactly.
      throw new RateLimitedError(
        `${limitMessage} Try again in ${String(decision.retryAfterSeconds)} seconds.`,
        decision.retryAfterSeconds,
      );
    }
    return decision;
  }
}

function refreshExpiry(env: Env, clock: Clock): Date {
  // A sliding window: each rotation extends the session from "now". Reuse detection is what stops
  // a stolen token from extending it forever — once the real client rotates, the thief's copy is
  // revoked and the family dies (ADR-0007).
  return new Date(clock.now().getTime() + env.REFRESH_TOKEN_TTL_DAYS * 86_400_000);
}

/**
 * SHA-256 over a secret, hex-encoded — shared by the OTP code and the refresh token.
 *
 * The salt mentioned in migration 002's comment is deliberately absent, and the reason is
 * arithmetic: a 6-digit code has 10^6 possible values, enumerable with or without a secret salt, so
 * a pepper would protect nothing. What protects a code is the attempt cap (docs/DATA-MODEL.md §3),
 * the per-number and per-IP rate limits, and the short TTL. The refresh token, at 256 bits of
 * entropy, has no space a precomputation could cover either.
 */
function sha256Hex(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

/** Constant-time comparison of a candidate code against its stored hash. */
function codesMatch(candidate: string, storedHashHex: string): boolean {
  const candidateHash = Buffer.from(sha256Hex(candidate), "hex");
  const storedHash = Buffer.from(storedHashHex, "hex");
  // timingSafeEqual throws on unequal lengths; both sides are fixed-width digests, but a malformed
  // row must not crash the login path, so the length is checked first.
  if (candidateHash.length === 0 || candidateHash.length !== storedHash.length) return false;
  return timingSafeEqual(candidateHash, storedHash);
}

/** A 256-bit opaque refresh token, base64url so any transport carries it unchanged. */
function newRefreshToken(): string {
  return randomBytes(32).toString("base64url");
}
