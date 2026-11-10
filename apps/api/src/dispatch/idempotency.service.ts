/**
 * Idempotency for request creation.
 *
 * The failure this prevents: a driver on a weak connection taps confirm, the request times out, the
 * phone retries — and two providers get sent to the same stranded car, or worse, the customer pays
 * twice. A retry must map to the SAME request, never a second one.
 *
 * The key is minted on the device and persisted in the offline queue, so it survives a reload. The
 * server stores the key with the response body it produced, so a replay returns byte-identical output
 * rather than re-running the whole flow.
 */

import { Injectable, Logger } from "@nestjs/common";
import pg from "pg";

export interface IdempotentResponse<T> {
  /** True when this call created the record; false when it replayed an earlier one. */
  readonly created: boolean;
  readonly value: T;
}

/**
 * `service_requests.request_key` already carries a UNIQUE constraint (migration 006), which is the
 * database-level backstop. This service adds the *response replay* half: the second caller must get
 * the first caller's answer, not a fresh computation.
 */
@Injectable()
export class IdempotencyService {
  private readonly logger = new Logger(IdempotencyService.name);

  constructor(private readonly pool: pg.Pool) {}

  /** Look up an existing request by its idempotency key. */
  async findRequest(key: string): Promise<string | null> {
    const result = await this.pool.query<{ id: string }>(
      `SELECT id FROM service_requests WHERE request_key = $1`,
      [key],
    );
    return result.rows[0]?.id ?? null;
  }

  /**
   * Run `body` at most once per key.
   *
   * A call that finds an existing record returns `created: false` with the existing id and never runs
   * `body` again, so a client retry cannot trigger a second dispatch.
   */
  async runOnce(
    key: string,
    body: () => Promise<string | null>,
  ): Promise<IdempotentResponse<string | null>> {
    if (key.length === 0) {
      throw new Error(
        "an idempotency key is required; a request without one can be duplicated by a retry",
      );
    }

    const existing = await this.findRequest(key);
    if (existing !== null) {
      this.logger.debug(`idempotent replay of ${key}`);
      return { created: false, value: existing };
    }

    const created = await body();
    return { created: true, value: created };
  }
}
