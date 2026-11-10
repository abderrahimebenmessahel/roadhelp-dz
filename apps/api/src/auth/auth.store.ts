/**
 * The auth store port: everything the auth service needs from the identity tables
 * (docs/DATA-MODEL.md §3 — `users`, `auth_otps`, `refresh_tokens`).
 *
 * Why a port and not direct SQL in the service: the unit tests must run without a database
 * (AGENTS.md §4, `verify:quick`), and the concurrency rules of ADR-0007 — rotation under a row
 * lock, reuse detection revoking a whole family — are DATA rules that the in-memory implementation
 * models and the Postgres implementation enforces with a transaction. The port is the contract
 * both sides satisfy.
 *
 * Every method that can be surprised by concurrent callers says so in its doc comment; those are
 * the methods where the difference between "works on a laptop" and "works in production" lives.
 */

import { DomainError, LOCALES, USER_ROLES } from "@roadhelp/shared";
import type { Locale, UserRole } from "@roadhelp/shared";

/** The columns of `users` this module reads (docs/DATA-MODEL.md §3). */
export interface UserRow {
  readonly id: string;
  readonly phone_e164: string;
  /** The database enum; validated against `@roadhelp/shared`'s USER_ROLES before it is trusted. */
  readonly role: string;
  readonly status: string;
  readonly display_name: string | null;
  readonly locale: string;
  /** null = no consent, and no consent means no service (docs/SECURITY.md §4, Law 18-07). */
  readonly consent_given_at: Date | null;
  readonly consent_version: string | null;
}

/** The columns of `auth_otps`. `code_hash` is a SHA-256 hex digest, never the code itself. */
export interface OtpRow {
  readonly id: string;
  readonly phone_e164: string;
  readonly code_hash: string;
  readonly channel: string;
  readonly purpose: string;
  /** Failed verification attempts so far. */
  readonly attempts: number;
  readonly expires_at: Date;
  readonly consumed_at: Date | null;
}

/** The columns of `refresh_tokens`. */
export interface RefreshTokenRow {
  readonly id: string;
  readonly user_id: string;
  readonly token_hash: string;
  /** Every token one login ever produced shares a family; revoking a family kills the session. */
  readonly family_id: string;
  readonly replaces_id: string | null;
  readonly revoked_at: Date | null;
  readonly expires_at: Date;
}

export interface NewRefreshToken {
  readonly userId: string;
  readonly tokenHash: string;
  readonly familyId: string;
  readonly replacesId: string | null;
  readonly expiresAt: Date;
}

export interface NewOtp {
  readonly phoneE164: string;
  /** SHA-256 of the 6-digit code. The code itself never reaches this layer. */
  readonly codeHash: string;
  readonly channel: string;
  readonly purpose: string;
  readonly expiresAt: Date;
}

/**
 * The outcome of a rotation attempt.
 *
 * `rotated` is the only success; the rest are authentication failures, deliberately not
 * distinguished to the client (see `auth.service.ts` for the single error they all become).
 */
export type RotationOutcome =
  | { readonly status: "rotated"; readonly tokenId: string; readonly userId: string }
  | { readonly status: "expired" }
  /** The presented token had already been used: its whole family was revoked as a consequence. */
  | { readonly status: "reused" }
  | { readonly status: "unknown" };

export interface RotateParams {
  /** SHA-256 of the token the client presented. */
  readonly oldTokenHash: string;
  /** SHA-256 of the freshly generated replacement. */
  readonly newTokenHash: string;
  readonly newTokenExpiresAt: Date;
  /** The instant to stamp `revoked_at`/`expires_at` comparisons against (injected clock). */
  readonly now: Date;
}

export interface AuthStore {
  findUserByPhone(phoneE164: string): Promise<UserRow | null>;

  /**
   * Create the customer for a phone number, or return the existing one.
   *
   * Phone is the identity (ADR-0007), so the insert is `ON CONFLICT (phone_e164) DO NOTHING`
   * followed by a select: two clients verifying at the same instant must both converge on ONE row,
   * and a unique-violation crash would be a login outage for a legitimate second device.
   *
   * A new user is created with `consent_given_at = null` — no consent, no service
   * (docs/SECURITY.md §4). The role is CUSTOMER: elevation to any other role is an admin action
   * with an audit-log row, never something an OTP login can grant itself.
   */
  findOrCreateUserByPhone(phoneE164: string): Promise<UserRow>;

  findUserById(userId: string): Promise<UserRow | null>;

  /** The newest live (unconsumed, unexpired) code for a phone number. */
  findActiveOtp(phoneE164: string, now: Date): Promise<OtpRow | null>;

  insertOtp(otp: NewOtp): Promise<void>;

  /**
   * Record one failed verification.
   *
   * A code that reaches its attempt cap is consumed here — dead — so a 6th attempt (even with the
   * right code) finds no live code. This is the "5-attempt cap" from docs/SECURITY.md §3
   * (Guessing an OTP).
   */
  recordFailedOtpAttempt(otpId: string, maxAttempts: number): Promise<void>;

  consumeOtp(otpId: string, now: Date): Promise<void>;

  insertRefreshToken(token: NewRefreshToken): Promise<{ id: string }>;

  findRefreshTokenByHash(tokenHash: string): Promise<RefreshTokenRow | null>;

  /** Revoke one token. No-op when it is already revoked. */
  revokeRefreshToken(tokenId: string, now: Date): Promise<void>;

  /**
   * Revoke every live token in a family.
   *
   * Used by logout, and by reuse detection after a rotation finds the presented token already
   * revoked (ADR-0007): a replayed token kills the whole login session.
   */
  revokeFamily(familyId: string, now: Date): Promise<void>;

  /**
   * Rotate a refresh token, atomically.
   *
   * The presented row is locked for the duration (`SELECT … FOR UPDATE`), so two concurrent
   * refreshes of the same token cannot both succeed: the second one observes the first's
   * revocation and is treated as a replay, which revokes the family. That is ADR-0007's reuse
   * detection, and it cannot be implemented by application-level checks alone.
   *
   * Expired-but-never-revoked tokens get `expired`, not `reused`: staleness is not an attack.
   */
  rotateRefreshToken(params: RotateParams): Promise<RotationOutcome>;
}

/**
 * Validate an untrusted `role` string against the shared union.
 *
 * The value comes from a database enum or a JWT claim — both trusted enough to read, neither trusted
 * enough to cast blindly. An unrecognised role fails closed: a token minted with a role this
 * application does not know must not grant access to anything (AGENTS.md §2.8).
 */
export function parseUserRole(raw: string): UserRole {
  if (!USER_ROLES.includes(raw as (typeof USER_ROLES)[number])) {
    throw new DomainError(
      "forbidden",
      `Unrecognised user role "${raw}"; refusing to authorise it.`,
    );
  }
  return raw as UserRole;
}

/**
 * Validate an untrusted `locale`; an unknown value falls back to Arabic, the primary language
 * (AGENTS.md §8). A locale is a display concern, so a safe fallback is right here where it would
 * not be right for a role.
 */
export function parseLocale(raw: string): Locale {
  return LOCALES.includes(raw as (typeof LOCALES)[number]) ? (raw as Locale) : "ar";
}

/** Only `ACTIVE` may act; a suspended or deleted account's tokens must not work. */
export function isActiveUserStatus(raw: string): boolean {
  return raw === "ACTIVE";
}
