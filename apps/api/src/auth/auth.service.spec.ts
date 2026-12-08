import { describe, expect, it } from "vitest";
import { createHash } from "node:crypto";
import { jwtVerify } from "jose";
import { fixedClock, type Clock } from "@roadhelp/shared";
import { buildConfig } from "../config/env.schema.js";
import type { Env } from "../config/env.schema.js";
import { AuthService, OTP_FAILURE_MESSAGE, REFRESH_FAILURE_MESSAGE } from "./auth.service.js";
import type { OtpChannel, OtpDeliveryPort } from "./auth.service.js";
import type {
  AuthStore,
  NewOtp,
  NewRefreshToken,
  OtpRow,
  RefreshTokenRow,
  RotateParams,
  RotationOutcome,
  UserRow,
} from "./auth.store.js";
import { InMemoryRateLimitStore } from "./rate-limit.store.js";
import type { RateLimitDecision } from "./rate-limit.store.js";
import { TokenService } from "./token.service.js";

/**
 * Unit tests for the auth service: the security promises of ADR-0007, without a database.
 *
 * The store is an in-memory double that models the same rules as `PgAuthStore` (rotation,
 * family-wide revocation on reuse, attempt cap). The rate limiter is the module's own in-memory
 * implementation — the one `RedisRateLimitStore` shares a contract with — and the clock is frozen,
 * so OTP expiry is a number here rather than a sleep (docs/DATA-MODEL.md §1).
 */

const NOW = Date.parse("2026-11-09T10:00:00Z");
/** A local-format mobile number: the form people actually type (ADR-0007). */
const LOCAL_PHONE = "0555 12 34 56";
const E164_PHONE = "+213555123456";

/** A valid, unique 9-digit mobile number for each index, for the per-IP budget test. */
function mobileNumber(index: number): string {
  return `+2137${String(70_000_000 + index).padStart(8, "0")}`;
}

function makeEnv(overrides: Record<string, unknown> = {}): Env {
  return buildConfig({
    API_PUBLIC_URL: "http://localhost:4000",

    OSRM_BASE_URL: "http://localhost:5000",
    // Required since the schema moved DATABASE_URL to a validated, non-nullable field: an app that
    // boots without a connection string fails on the first query, not at boot (AGENTS.md §2.2).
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

/** Mutable copies of the row shapes, so a test can suspend or delete an account. */
interface FakeUser {
  id: string;
  phone_e164: string;
  role: string;
  status: string;
  display_name: string | null;
  locale: string;
  consent_given_at: Date | null;
  consent_version: string | null;
}
interface FakeOtp {
  id: string;
  phone_e164: string;
  code_hash: string;
  channel: string;
  purpose: string;
  attempts: number;
  expires_at: Date;
  consumed_at: Date | null;
}
interface FakeToken {
  id: string;
  user_id: string;
  token_hash: string;
  family_id: string;
  replaces_id: string | null;
  revoked_at: Date | null;
  expires_at: Date;
}

/**
 * The in-memory auth store.
 *
 * It models the rules the Postgres implementation enforces in SQL: a row-locked rotation (which a
 * single-threaded fake reproduces exactly), family-wide revocation on reuse, and a code that dies
 * at its attempt cap. The point of the unit suite is the SERVICE's decisions given those rules.
 */
class FakeAuthStore implements AuthStore {
  readonly users: FakeUser[] = [];
  readonly otps: FakeOtp[] = [];
  readonly tokens: FakeToken[] = [];
  private counter = 0;

  private nextId(prefix: string): string {
    this.counter += 1;
    return `${prefix}-${String(this.counter)}`;
  }

  // Every method is a synchronous map operation behind a Promise: the repo's lint config rejects an
  // `async` function with no `await`, and awaiting nothing would be theatre.
  findUserByPhone(phoneE164: string): Promise<UserRow | null> {
    return Promise.resolve(this.users.find((user) => user.phone_e164 === phoneE164) ?? null);
  }

  findOrCreateUserByPhone(phoneE164: string): Promise<UserRow> {
    const existing = this.users.find((user) => user.phone_e164 === phoneE164);
    if (existing !== undefined) return Promise.resolve(existing);
    // The defaults the migration's column defaults describe: CUSTOMER, ACTIVE, ar, and — the point
    // of the test below — consent_given_at NULL.
    const created: FakeUser = {
      id: this.nextId("user"),
      phone_e164: phoneE164,
      role: "CUSTOMER",
      status: "ACTIVE",
      display_name: null,
      locale: "ar",
      consent_given_at: null,
      consent_version: null,
    };
    this.users.push(created);
    return Promise.resolve(created);
  }

  findUserById(userId: string): Promise<UserRow | null> {
    return Promise.resolve(this.users.find((user) => user.id === userId) ?? null);
  }

  findActiveOtp(phoneE164: string, now: Date): Promise<OtpRow | null> {
    const live = this.otps.filter(
      (otp) => otp.phone_e164 === phoneE164 && otp.consumed_at === null && otp.expires_at > now,
    );
    // Newest first, exactly as the SQL's ORDER BY created_at DESC does.
    return Promise.resolve(live.at(-1) ?? null);
  }

  insertOtp(otp: NewOtp): Promise<void> {
    this.otps.push({
      id: this.nextId("otp"),
      phone_e164: otp.phoneE164,
      code_hash: otp.codeHash,
      channel: otp.channel,
      purpose: otp.purpose,
      attempts: 0,
      expires_at: otp.expiresAt,
      consumed_at: null,
    });
    return Promise.resolve();
  }

  recordFailedOtpAttempt(otpId: string, maxAttempts: number): Promise<void> {
    const otp = this.otps.find((candidate) => candidate.id === otpId);
    if (otp !== undefined) {
      otp.attempts += 1;
      if (otp.attempts >= maxAttempts) otp.consumed_at = new Date();
    }
    return Promise.resolve();
  }

  consumeOtp(otpId: string, now: Date): Promise<void> {
    const otp = this.otps.find((candidate) => candidate.id === otpId);
    if (otp !== undefined) otp.consumed_at = now;
    return Promise.resolve();
  }

  insertRefreshToken(token: NewRefreshToken): Promise<{ id: string }> {
    const id = this.nextId("token");
    this.tokens.push({
      id,
      user_id: token.userId,
      token_hash: token.tokenHash,
      family_id: token.familyId,
      replaces_id: token.replacesId,
      revoked_at: null,
      expires_at: token.expiresAt,
    });
    return Promise.resolve({ id });
  }

  findRefreshTokenByHash(tokenHash: string): Promise<RefreshTokenRow | null> {
    return Promise.resolve(this.tokens.find((token) => token.token_hash === tokenHash) ?? null);
  }

  revokeRefreshToken(tokenId: string, now: Date): Promise<void> {
    const token = this.tokens.find((candidate) => candidate.id === tokenId);
    if (token !== undefined && token.revoked_at === null) token.revoked_at = now;
    return Promise.resolve();
  }

  revokeFamily(familyId: string, now: Date): Promise<void> {
    for (const token of this.tokens) {
      if (token.family_id === familyId && token.revoked_at === null) token.revoked_at = now;
    }
    return Promise.resolve();
  }

  rotateRefreshToken(params: RotateParams): Promise<RotationOutcome> {
    const current = this.tokens.find((token) => token.token_hash === params.oldTokenHash);
    if (current === undefined) return Promise.resolve({ status: "unknown" });
    if (current.revoked_at !== null) {
      // The revocation is synchronous inside this fake, so the status can be returned immediately;
      // the real store does the same work inside its transaction before answering "reused".
      void this.revokeFamily(current.family_id, params.now);
      return Promise.resolve({ status: "reused" });
    }
    if (current.expires_at.getTime() <= params.now.getTime()) {
      return Promise.resolve({ status: "expired" });
    }
    const id = this.nextId("token");
    this.tokens.push({
      id,
      user_id: current.user_id,
      token_hash: params.newTokenHash,
      family_id: current.family_id,
      replaces_id: current.id,
      revoked_at: null,
      expires_at: params.newTokenExpiresAt,
    });
    current.revoked_at = params.now;
    return Promise.resolve({ status: "rotated", tokenId: id, userId: current.user_id });
  }
}

/**
 * The in-memory limiter with a switch that simulates Redis being unreachable.
 *
 * The real `RedisRateLimitStore` fails closed by throwing; this reproduces that at the port level
 * so the test can assert the service turns an infrastructure failure into `integration_unavailable`
 * rather than letting the request through unlimited (docs/SECURITY.md §3-D).
 */
class FailingRateLimitStore extends InMemoryRateLimitStore {
  failNext = false;

  override consume(key: string, limit: number, windowSeconds: number): Promise<RateLimitDecision> {
    if (this.failNext) {
      this.failNext = false;
      return Promise.reject(new Error("connect ECONNREFUSED 127.0.0.1:6379"));
    }
    return super.consume(key, limit, windowSeconds);
  }
}

/** Records what the service asked it to deliver; a test reads the code from here and nowhere else. */
class CapturingDelivery implements OtpDeliveryPort {
  readonly sent: { phone: string; code: string; channel: OtpChannel }[] = [];

  deliver(phoneE164: string, code: string, channel: OtpChannel): Promise<void> {
    this.sent.push({ phone: phoneE164, code, channel });
    return Promise.resolve();
  }

  lastCode(): string {
    const last = this.sent.at(-1);
    if (last === undefined) throw new Error("no code was delivered");
    return last.code;
  }
}

interface Harness {
  readonly service: AuthService;
  readonly store: FakeAuthStore;
  readonly delivery: CapturingDelivery;
  readonly limits: FailingRateLimitStore;
  readonly env: Env;
  readonly tokens: TokenService;
}

/** A service over fresh fakes; `store` can be supplied to share one account's state. */
function makeService(
  clock: Clock = fixedClock(NOW),
  env: Env = makeEnv(),
  store: AuthStore = new FakeAuthStore(),
): Harness {
  const limits = new FailingRateLimitStore();
  const delivery = new CapturingDelivery();
  const tokens = new TokenService(env);
  const concreteStore = store as FakeAuthStore;
  return {
    service: new AuthService(store, limits, delivery, tokens, env, clock),
    store: concreteStore,
    delivery,
    limits,
    env,
    tokens,
  };
}

/** SHA-256 of a code, computed independently of the service, for the "stored hashed" assertions. */
function sha256Hex(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

describe("AuthService.requestOtp", () => {
  it("normalises a local-format number and returns the documented body without the code", async () => {
    const h = makeService();

    const outcome = await h.service.requestOtp({ phone: LOCAL_PHONE, ip: "41.105.0.1" });

    expect(outcome.result).toEqual({
      sent: true,
      channel: "SMS",
      expiresInSeconds: h.env.OTP_TTL_SECONDS,
    });
    // The code leaves the process exactly once, through the delivery port — never in the response.
    const code = h.delivery.lastCode();
    expect(outcome.result).not.toHaveProperty("code");
    expect(JSON.stringify(outcome.result)).not.toContain(code);
  });

  it("stores only a SHA-256 hash of the code, never the code itself", async () => {
    const h = makeService();
    await h.service.requestOtp({ phone: LOCAL_PHONE, ip: "41.105.0.1" });
    const code = h.delivery.lastCode();

    expect(code).toMatch(/^\d{6}$/);
    expect(h.store.otps).toHaveLength(1);
    const stored = h.store.otps[0];
    expect(stored?.code_hash).toBe(sha256Hex(code));
    // A plaintext code anywhere in the row is the bug this guards.
    expect(stored?.code_hash).not.toContain(code);
    expect(h.delivery.sent).toEqual([{ phone: E164_PHONE, code, channel: "SMS" }]);
  });

  it("rejects a number that is not Algerian, and stores nothing for it", async () => {
    const h = makeService();

    await expect(h.service.requestOtp({ phone: "+33612345678", ip: "41.105.0.1" })).rejects.toThrow(
      /not a valid Algerian phone number/,
    );
    expect(h.store.otps).toHaveLength(0);
  });

  it("honours an explicit EMAIL channel", async () => {
    const h = makeService();
    const outcome = await h.service.requestOtp({
      phone: LOCAL_PHONE,
      channel: "EMAIL",
      ip: "41.105.0.1",
    });
    expect(outcome.result.channel).toBe("EMAIL");
    expect(h.delivery.sent[0]?.channel).toBe("EMAIL");
  });

  it("allows at most OTP_MAX_PER_NUMBER_PER_15MIN requests per number, then rate-limits", async () => {
    const h = makeService();

    for (let attempt = 0; attempt < h.env.OTP_MAX_PER_NUMBER_PER_15MIN; attempt += 1) {
      const outcome = await h.service.requestOtp({ phone: LOCAL_PHONE, ip: "41.105.0.1" });
      expect(outcome.rateLimit.remaining).toBe(h.env.OTP_MAX_PER_NUMBER_PER_15MIN - attempt - 1);
    }
    // The 4th never reaches the store: an SMS bomb is stopped before a code exists.
    await expect(h.service.requestOtp({ phone: LOCAL_PHONE, ip: "41.105.0.1" })).rejects.toThrow(
      /Too many code requests for this phone number/,
    );
    expect(h.store.otps).toHaveLength(h.env.OTP_MAX_PER_NUMBER_PER_15MIN);
  });

  it("limits per IP independently, so one address cannot drain many numbers", async () => {
    const h = makeService();

    for (let index = 0; index < h.env.OTP_MAX_PER_IP_PER_HOUR; index += 1) {
      await h.service.requestOtp({ phone: mobileNumber(index), ip: "41.105.0.9" });
    }
    await expect(
      h.service.requestOtp({ phone: mobileNumber(999), ip: "41.105.0.9" }),
    ).rejects.toThrow(/Too many code requests from this network/);
    // A different IP is a different budget: the per-number limit was never reached for this number.
    await expect(
      h.service.requestOtp({ phone: mobileNumber(999), ip: "41.105.0.10" }),
    ).resolves.toMatchObject({ result: { sent: true } });
  });

  it("fails the request with 503 semantics when the rate limiter cannot be reached", async () => {
    const h = makeService();
    h.limits.failNext = true;

    await expect(h.service.requestOtp({ phone: LOCAL_PHONE, ip: "41.105.0.1" })).rejects.toThrow(
      /currently unavailable/,
    );
    expect(h.store.otps).toHaveLength(0);
  });
});

describe("AuthService.verifyOtp", () => {
  async function requestCode(h: Harness): Promise<string> {
    await h.service.requestOtp({ phone: LOCAL_PHONE, ip: "41.105.0.1" });
    return h.delivery.lastCode();
  }

  it("mints the documented token pair and user view for a correct code", async () => {
    const h = makeService();
    const code = await requestCode(h);

    const session = await h.service.verifyOtp({ phone: LOCAL_PHONE, code });

    expect(session.expiresIn).toBe(h.env.ACCESS_TOKEN_TTL_SECONDS);
    expect(session.user).toEqual({
      id: expect.any(String),
      // maskPhoneNumber("+213555123456"): only the operator prefix and the last two digits survive,
      // so a response body carries a number nobody can reconstruct (docs/SECURITY.md §3-I).
      phoneMasked: "+213 55 … 56",
      role: "CUSTOMER",
      locale: "ar",
      // A brand-new account has not consented: no consent, no service (docs/SECURITY.md §4).
      consentGiven: false,
    });
    const verified = await jwtVerify(
      session.accessToken,
      new TextEncoder().encode(h.env.JWT_ACCESS_SECRET),
      { issuer: h.env.JWT_ISSUER, audience: h.env.JWT_AUDIENCE },
    );
    // Bracket access: jose types custom claims through an index signature, and the repo compiles
    // with `noPropertyAccessFromIndexSignature` — a dot access here is a type error, not a style
    // choice.
    expect(verified.payload["sub"]).toBe(session.user.id);
    expect(verified.payload["role"]).toBe("CUSTOMER");
    expect(verified.payload["locale"]).toBe("ar");
    expect(verified.payload["tv"]).toBe(1);
  });

  it("creates the account with consent_given_at null and reuses it on the next login", async () => {
    const h = makeService();
    const first = await h.service.verifyOtp({ phone: LOCAL_PHONE, code: await requestCode(h) });

    const stored = await h.store.findUserByPhone(E164_PHONE);
    expect(stored?.role).toBe("CUSTOMER");
    expect(stored?.locale).toBe("ar");
    expect(stored?.consent_given_at).toBeNull();

    await requestCode(h);
    const second = await h.service.verifyOtp({
      phone: LOCAL_PHONE,
      code: h.delivery.lastCode(),
    });
    expect(second.user.id).toBe(first.user.id);
    expect(h.store.users).toHaveLength(1);
  });

  it("consumes the code, so a replay of the same code fails", async () => {
    const h = makeService();
    const code = await requestCode(h);
    await h.service.verifyOtp({ phone: LOCAL_PHONE, code });

    await expect(h.service.verifyOtp({ phone: LOCAL_PHONE, code })).rejects.toThrow(
      OTP_FAILURE_MESSAGE,
    );
  });

  it("fails a wrong code with the one generic message (no account enumeration)", async () => {
    const h = makeService();
    await requestCode(h);

    await expect(h.service.verifyOtp({ phone: LOCAL_PHONE, code: "000000" })).rejects.toThrow(
      OTP_FAILURE_MESSAGE,
    );
    // The near-miss code is refused just as hard as a random one.
    const real = h.delivery.lastCode();
    const nearMiss = real === "123456" ? "123457" : "123456";
    await expect(h.service.verifyOtp({ phone: LOCAL_PHONE, code: nearMiss })).rejects.toThrow(
      OTP_FAILURE_MESSAGE,
    );
  });

  it("answers a number that never requested a code exactly like a wrong code", async () => {
    const h = makeService();
    await requestCode(h);

    const error = await h.service
      .verifyOtp({ phone: "0661 00 00 00", code: h.delivery.lastCode() })
      .catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toBe(OTP_FAILURE_MESSAGE);
  });

  it("kills the code after OTP_MAX_ATTEMPTS failures, so a 6th attempt fails even when correct", async () => {
    const h = makeService();
    const code = await requestCode(h);

    for (let attempt = 0; attempt < h.env.OTP_MAX_ATTEMPTS; attempt += 1) {
      await expect(h.service.verifyOtp({ phone: LOCAL_PHONE, code: "000000" })).rejects.toThrow(
        OTP_FAILURE_MESSAGE,
      );
    }
    // The right code is now useless: the code is dead, not merely wrong.
    await expect(h.service.verifyOtp({ phone: LOCAL_PHONE, code })).rejects.toThrow(
      OTP_FAILURE_MESSAGE,
    );
    expect(h.store.otps[0]?.consumed_at).not.toBeNull();
  });

  it("rejects an expired code", async () => {
    const h = makeService();
    const code = await requestCode(h);

    // Same store, a clock already past the TTL: the code expired, nothing was rewritten.
    const later = makeService(fixedClock(NOW + h.env.OTP_TTL_SECONDS * 1000 + 1), h.env, h.store);
    await expect(later.service.verifyOtp({ phone: LOCAL_PHONE, code })).rejects.toThrow(
      OTP_FAILURE_MESSAGE,
    );
  });

  it("rate-limits verification attempts per phone, across code generations", async () => {
    const h = makeService();
    await requestCode(h);
    // One code's worth of attempts, six times over: the derived budget is OTP_MAX_ATTEMPTS * 6.
    // The code itself dies after five attempts, but the per-phone budget outlives it — a
    // brute-forcer who keeps requesting fresh codes cannot buy a fresh guessing budget.
    const budget = h.env.OTP_MAX_ATTEMPTS * 6;

    for (let attempt = 0; attempt < budget; attempt += 1) {
      await expect(h.service.verifyOtp({ phone: LOCAL_PHONE, code: "000000" })).rejects.toThrow(
        OTP_FAILURE_MESSAGE,
      );
    }
    await expect(h.service.verifyOtp({ phone: LOCAL_PHONE, code: "000000" })).rejects.toThrow(
      /Too many verification attempts/,
    );
  });

  it("still authenticates a suspended account; rejecting it is the guard's job", async () => {
    // docs/API-DESIGN.md §2: a PENDING provider "may authenticate" and is refused on job routes.
    // The same principle applies to a suspended account, so the token is issued and every route
    // denies it (see auth.guard.spec.ts).
    const h = makeService();
    const session = await h.service.verifyOtp({ phone: LOCAL_PHONE, code: await requestCode(h) });
    const user = h.store.users[0];
    if (user !== undefined) user.status = "SUSPENDED";

    await requestCode(h);
    const second = await h.service.verifyOtp({
      phone: LOCAL_PHONE,
      code: h.delivery.lastCode(),
    });
    expect(second.user.id).toBe(session.user.id);
  });
});

describe("AuthService.refresh", () => {
  async function login(h: Harness) {
    await h.service.requestOtp({ phone: LOCAL_PHONE, ip: "41.105.0.1" });
    return h.service.verifyOtp({ phone: LOCAL_PHONE, code: h.delivery.lastCode() });
  }

  it("rotates the token: the old one is revoked, the new one continues the family", async () => {
    const h = makeService();
    const session = await login(h);

    const rotated = await h.service.refresh({ refreshToken: session.refreshToken });

    // The refresh token is fresh randomness; the access token is NOT asserted to differ, because
    // a JWT over identical claims in the same second is byte-identical by construction — the
    // rotation that matters here is the refresh token's.
    expect(rotated.refreshToken).not.toBe(session.refreshToken);
    const oldRow = h.store.tokens.find(
      (token) => token.token_hash === sha256Hex(session.refreshToken),
    );
    const newRow = h.store.tokens.find(
      (token) => token.token_hash === sha256Hex(rotated.refreshToken),
    );
    expect(oldRow?.revoked_at).not.toBeNull();
    expect(newRow?.family_id).toBe(oldRow?.family_id);
    expect(newRow?.replaces_id).toBe(oldRow?.id);
  });

  it("refuses the token it just rotated out", async () => {
    // ADR-0007: a rotated token IS a revoked token, and a revoked token is a replay.
    const h = makeService();
    const session = await login(h);
    await h.service.refresh({ refreshToken: session.refreshToken });

    await expect(h.service.refresh({ refreshToken: session.refreshToken })).rejects.toThrow(
      REFRESH_FAILURE_MESSAGE,
    );
  });

  it("kills the whole family when a revoked token is replayed", async () => {
    const h = makeService();
    const session = await login(h);
    const rotated = await h.service.refresh({ refreshToken: session.refreshToken });

    // The replay is detected, and the family — including the CURRENT token — dies with it.
    await expect(h.service.refresh({ refreshToken: session.refreshToken })).rejects.toThrow(
      REFRESH_FAILURE_MESSAGE,
    );
    await expect(h.service.refresh({ refreshToken: rotated.refreshToken })).rejects.toThrow(
      REFRESH_FAILURE_MESSAGE,
    );
    for (const token of h.store.tokens) {
      expect(token.revoked_at).not.toBeNull();
    }
  });

  it("refuses an unknown token and an expired token", async () => {
    const h = makeService();
    await expect(h.service.refresh({ refreshToken: "never-issued" })).rejects.toThrow(
      REFRESH_FAILURE_MESSAGE,
    );

    const session = await login(h);
    const row = h.store.tokens[0];
    if (row !== undefined) row.expires_at = new Date(NOW - 1000);
    await expect(h.service.refresh({ refreshToken: session.refreshToken })).rejects.toThrow(
      REFRESH_FAILURE_MESSAGE,
    );
  });

  it("refuses a session whose account was deleted or suspended after login", async () => {
    const h = makeService();
    const session = await login(h);
    const user = h.store.users[0];
    if (user !== undefined) user.status = "DELETED";

    // A status failure gets its own message: the caller already holds a valid credential, so
    // telling them the account cannot sign in is not account enumeration — and it is the only
    // message a suspended user can act on.
    await expect(h.service.refresh({ refreshToken: session.refreshToken })).rejects.toThrow(
      "This account cannot sign in at the moment. Please contact support.",
    );
  });

  it("mints a fresh access token whose claims match the account", async () => {
    const h = makeService();
    const session = await login(h);
    const rotated = await h.service.refresh({ refreshToken: session.refreshToken });

    const verified = await jwtVerify(
      rotated.accessToken,
      new TextEncoder().encode(h.env.JWT_ACCESS_SECRET),
      { issuer: h.env.JWT_ISSUER, audience: h.env.JWT_AUDIENCE },
    );
    expect(verified.payload["sub"]).toBe(session.user.id);
    expect(rotated.user).toEqual(session.user);
  });
});

describe("AuthService.logout", () => {
  it("revokes the presented token's family, so even a rotated sibling stops working", async () => {
    const h = makeService();
    await h.service.requestOtp({ phone: LOCAL_PHONE, ip: "41.105.0.1" });
    const session = await h.service.verifyOtp({ phone: LOCAL_PHONE, code: h.delivery.lastCode() });
    const rotated = await h.service.refresh({ refreshToken: session.refreshToken });

    await h.service.logout({ refreshToken: rotated.refreshToken });

    await expect(h.service.refresh({ refreshToken: rotated.refreshToken })).rejects.toThrow(
      REFRESH_FAILURE_MESSAGE,
    );
    await expect(h.service.refresh({ refreshToken: session.refreshToken })).rejects.toThrow(
      REFRESH_FAILURE_MESSAGE,
    );
  });

  it("is a silent no-op for a token this deployment never knew", async () => {
    const h = makeService();
    await expect(h.service.logout({ refreshToken: "never-issued" })).resolves.toBeUndefined();
  });
});
