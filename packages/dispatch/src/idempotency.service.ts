/**
 * Idempotency for request creation.
 *
 * The failure this prevents: a driver on a weak connection taps confirm, the request times out, the
 * phone retries — and two providers get sent to the same stranded car, or worse, the customer is
 * charged twice. A retry must map to the SAME request, never a second one.
 *
 * The key is minted on the device and persisted in the offline queue, so it survives a reload. The
 * server stores the request row under that key, and a replay returns the SAME request id and never
 * re-runs the body: the caller then answers from the row it already has, so the client sees a
 * consistent record instead of a second dispatch.
 *
 * What this service does NOT claim: it does not cache a serialized HTTP response. The stored record
 * is the request row, and whatever the route returns on a replay is read back from that row. (An
 * earlier version of this comment promised "byte-identical output", which nothing here stored.)
 */

import type pg from "pg";
import { DomainError } from "@roadhelp/shared";

export interface IdempotentResponse<T> {
  /** True when this call created the record; false when it replayed an earlier one. */
  readonly created: boolean;
  readonly value: T;
}

/**
 * `service_requests.request_key` already carries a UNIQUE constraint (migration 006), which is the
 * database-level backstop. This service adds the *replay* half: the second caller must get the first
 * caller's answer, not a fresh computation.
 */
export class IdempotencyService {
  constructor(private readonly pool: pg.Pool) {}

  /**
   * Look up an existing request by its idempotency key.
   *
   * `expectedCustomerId` is what makes the lookup safe rather than an oracle: a key that exists but
   * belongs to a different customer is a collision (a client bug, or someone guessing keys), and
   * answering with that request id would leak another driver's job. It throws instead.
   */
  async findRequest(key: string, expectedCustomerId: string | null = null): Promise<string | null> {
    const result = await this.pool.query<{ id: string; customer_id: string }>(
      `SELECT id, customer_id FROM service_requests WHERE request_key = $1`,
      [key],
    );
    const row = result.rows[0];
    if (row === undefined) return null;
    if (expectedCustomerId !== null && row.customer_id !== expectedCustomerId) {
      throw new DomainError(
        "forbidden",
        "This idempotency key belongs to another account. Each device must mint its own key.",
      );
    }
    return row.id;
  }

  /**
   * Run `body` at most once per key.
   *
   * A call that finds an existing record returns `created: false` with the existing id and never runs
   * `body` again, so a client retry cannot trigger a second dispatch.
   *
   * The check-then-act is closed by the database, not by hope: when two retries of the same key race,
   * both can see "absent", but only one INSERT of `request_key` can commit. The loser catches the
   * unique violation, re-reads the winner's row, and returns it as a replay — which is exactly the
   * answer a client on a flaky connection needs, and the answer a check-then-act alone cannot give.
   */
  async runOnce(
    key: string,
    body: () => Promise<string | null>,
    expectedCustomerId: string | null = null,
  ): Promise<IdempotentResponse<string | null>> {
    if (key.length === 0) {
      throw new Error(
        "an idempotency key is required; a request without one can be duplicated by a retry",
      );
    }

    const existing = await this.findRequest(key, expectedCustomerId);
    if (existing !== null) {
      return { created: false, value: existing };
    }

    try {
      const created = await body();
      return { created: true, value: created };
    } catch (error) {
      if (!isUniqueViolation(error)) throw error;
      // Another caller won the race for this key while we were creating ours. Their row IS the answer.
      const winner = await this.findRequest(key, expectedCustomerId);
      if (winner === null) {
        throw new Error(
          `idempotency key ${key} produced a unique violation but no row; the request row it created ` +
            `is missing, which is a bug rather than a race`,
        );
      }
      return { created: false, value: winner };
    }
  }
}

/** PostgreSQL unique-violation: the signal that another caller created this key first. */
function isUniqueViolation(error: unknown): boolean {
  return (
    typeof error === "object" && error !== null && (error as { code?: unknown }).code === "23505"
  );
}
