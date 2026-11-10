/**
 * The Postgres implementation of the auth store (docs/DATA-MODEL.md §3).
 *
 * Every statement is parameterised: values never reach the SQL text. That is the
 * "never string concatenation" rule from docs/SECURITY.md §5, and `node-postgres`' placeholders
 * (`$1`) are what enforce it at compile time of the query itself.
 *
 * The pool is created here and owned here, so the store can also be shut down (Nest calls
 * `onModuleDestroy`): a module that opens a pool and never ends it keeps the process — and every
 * integration test's container — alive after teardown.
 */

import type pg from "pg";
import { DomainError } from "@roadhelp/shared";
import { createPool } from "../db/repository.js";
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

/**
 * The one failure message a caller may return for a bad code, an unknown number AND an inactive
 * account. Distinguishing them would tell a prober which phone numbers exist and which are banned
 * (docs/SECURITY.md §3, Spoofing / account enumeration).
 */
const GENERIC_SIGN_IN_FAILURE = "That phone number or code is not valid";

const USER_COLUMNS = `id, phone_e164, role, status, display_name, locale, consent_given_at, consent_version`;
const OTP_COLUMNS = `id, phone_e164, code_hash, channel, purpose, attempts, expires_at, consumed_at`;
const TOKEN_COLUMNS = `id, user_id, token_hash, family_id, replaces_id, revoked_at, expires_at`;

export class PgAuthStore implements AuthStore {
  private readonly pool: pg.Pool;

  constructor(connectionString: string) {
    this.pool = createPool(connectionString);
  }

  async findUserByPhone(phoneE164: string): Promise<UserRow | null> {
    const result = await this.pool.query<UserRow>(
      `SELECT ${USER_COLUMNS} FROM users WHERE phone_e164 = $1`,
      [phoneE164],
    );
    return result.rows[0] ?? null;
  }

  async findOrCreateUserByPhone(phoneE164: string): Promise<UserRow> {
    // DO NOTHING + SELECT rather than a raised unique violation: two devices verifying at the same
    // instant must converge on one row, and a crash there would be a login outage (see auth.store.ts).
    const inserted = await this.pool.query<UserRow>(
      `INSERT INTO users (phone_e164, role, status, locale, consent_given_at)
       VALUES ($1, 'CUSTOMER', 'ACTIVE', 'ar', NULL)
       ON CONFLICT (phone_e164) DO NOTHING
       RETURNING ${USER_COLUMNS}`,
      [phoneE164],
    );
    const created = inserted.rows[0];
    if (created !== undefined) return created;

    const existing = await this.findUserByPhone(phoneE164);
    if (existing === null) {
      // The insert conflicted and the row then vanished (a hard delete between the two statements).
      // Guessing here would mint a token for a user that does not exist, so refuse instead.
      throw new DomainError(
        "conflict",
        "The account for this phone number was removed while signing in; please try again.",
      );
    }

    // A suspended or deleted account must not mint a session (found by review: verifyOtp succeeded
    // for a banned user, and only the NEXT request's guard noticed — minting credentials and a
    // refresh_tokens row in the meantime). The guard keeps working as the second layer; this is the
    // first, at the only moment the credentials are created.
    //
    // The message is deliberately the same generic failure the caller already returns for a wrong
    // code, because "this account is suspended" would tell a prober which numbers exist.
    if (existing.status !== "ACTIVE") {
      throw new DomainError("unauthenticated", GENERIC_SIGN_IN_FAILURE);
    }
    return existing;
  }

  async findUserById(userId: string): Promise<UserRow | null> {
    const result = await this.pool.query<UserRow>(
      `SELECT ${USER_COLUMNS} FROM users WHERE id = $1`,
      [userId],
    );
    return result.rows[0] ?? null;
  }

  async findActiveOtp(phoneE164: string, now: Date): Promise<OtpRow | null> {
    const result = await this.pool.query<OtpRow>(
      `SELECT ${OTP_COLUMNS} FROM auth_otps
       WHERE phone_e164 = $1 AND consumed_at IS NULL AND expires_at > $2
       ORDER BY created_at DESC
       LIMIT 1`,
      [phoneE164, now],
    );
    return result.rows[0] ?? null;
  }

  async insertOtp(otp: NewOtp): Promise<void> {
    await this.pool.query(
      `INSERT INTO auth_otps (phone_e164, code_hash, channel, purpose, expires_at)
       VALUES ($1, $2, $3, $4, $5)`,
      [otp.phoneE164, otp.codeHash, otp.channel, otp.purpose, otp.expiresAt],
    );
  }

  async recordFailedOtpAttempt(otpId: string, maxAttempts: number): Promise<void> {
    // The cap kills the code in the same statement that counts the attempt, so there is no window
    // in which a dead code still looks alive (docs/SECURITY.md §3, guessing an OTP). (SQL comments
    // are `--`, not `//` — the integration suite exists partly to catch exactly that.)
    await this.pool.query(
      `UPDATE auth_otps
       SET attempts = attempts + 1,
           consumed_at = CASE WHEN attempts + 1 >= $2 THEN now() ELSE consumed_at END
       WHERE id = $1`,
      [otpId, maxAttempts],
    );
  }

  async consumeOtp(otpId: string, now: Date): Promise<void> {
    await this.pool.query(
      `UPDATE auth_otps SET consumed_at = $2 WHERE id = $1 AND consumed_at IS NULL`,
      [otpId, now],
    );
  }

  async insertRefreshToken(token: NewRefreshToken): Promise<{ id: string }> {
    const result = await this.pool.query<{ id: string }>(
      `INSERT INTO refresh_tokens (user_id, token_hash, family_id, replaces_id, expires_at)
       VALUES ($1, $2, $3, $4, $5)
       RETURNING id`,
      [token.userId, token.tokenHash, token.familyId, token.replacesId, token.expiresAt],
    );
    const row = result.rows[0];
    if (row === undefined) {
      throw new DomainError(
        "conflict",
        "The refresh token row could not be read back after insert.",
      );
    }
    return row;
  }

  async findRefreshTokenByHash(tokenHash: string): Promise<RefreshTokenRow | null> {
    const result = await this.pool.query<RefreshTokenRow>(
      `SELECT ${TOKEN_COLUMNS} FROM refresh_tokens WHERE token_hash = $1`,
      [tokenHash],
    );
    return result.rows[0] ?? null;
  }

  async revokeRefreshToken(tokenId: string, now: Date): Promise<void> {
    await this.pool.query(
      `UPDATE refresh_tokens SET revoked_at = $2 WHERE id = $1 AND revoked_at IS NULL`,
      [tokenId, now],
    );
  }

  async revokeFamily(familyId: string, now: Date): Promise<void> {
    await this.pool.query(
      `UPDATE refresh_tokens SET revoked_at = $2 WHERE family_id = $1 AND revoked_at IS NULL`,
      [familyId, now],
    );
  }

  async rotateRefreshToken(params: RotateParams): Promise<RotationOutcome> {
    // The row lock is the whole point: two clients racing with the same token must not both be
    // told "rotated". The loser observes the winner's revocation and triggers reuse detection,
    // which revokes the family — exactly ADR-0007's defence, enforced by the database.
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");

      const locked = await client.query<RefreshTokenRow>(
        `SELECT ${TOKEN_COLUMNS} FROM refresh_tokens WHERE token_hash = $1 FOR UPDATE`,
        [params.oldTokenHash],
      );
      const current = locked.rows[0];
      if (current === undefined) {
        await client.query("ROLLBACK");
        return { status: "unknown" };
      }

      if (current.revoked_at !== null) {
        // Reuse detection: this token was already spent. The whole family goes with it.
        await client.query(
          `UPDATE refresh_tokens SET revoked_at = $2 WHERE family_id = $1 AND revoked_at IS NULL`,
          [current.family_id, params.now],
        );
        await client.query("COMMIT");
        return { status: "reused" };
      }

      if (current.expires_at.getTime() <= params.now.getTime()) {
        await client.query("ROLLBACK");
        return { status: "expired" };
      }

      const inserted = await client.query<{ id: string }>(
        `INSERT INTO refresh_tokens (user_id, token_hash, family_id, replaces_id, expires_at)
         VALUES ($1, $2, $3, $4, $5)
         RETURNING id`,
        [
          current.user_id,
          params.newTokenHash,
          current.family_id,
          current.id,
          params.newTokenExpiresAt,
        ],
      );
      const newRow = inserted.rows[0];
      if (newRow === undefined) {
        throw new DomainError("conflict", "The rotated refresh token row could not be read back.");
      }
      await client.query(`UPDATE refresh_tokens SET revoked_at = $2 WHERE id = $1`, [
        current.id,
        params.now,
      ]);
      await client.query("COMMIT");
      return { status: "rotated", tokenId: newRow.id, userId: current.user_id };
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }

  /** Shut the pool down with the Nest module, so the process can exit cleanly. */
  async onModuleDestroy(): Promise<void> {
    await this.pool.end();
  }
}
