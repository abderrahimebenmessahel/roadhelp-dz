/**
 * The acceptance path — the one place a job is won.
 *
 * ADR-0015, in one transaction:
 *   1. lock the request row,
 *   2. accept the offer only if it is still OFFERED,
 *   3. transition the request to ACCEPTED,
 *   4. expire every sibling offer so a late acceptance has nothing to accept,
 *   5. append the history row.
 *
 * Why a single transaction matters: three of those five steps can race with three other actors (the
 * customer cancelling, another provider accepting, the offer timer expiring). Splitting them across
 * statements — or across HTTP requests — is exactly how a job gets double-booked and how a provider
 * ends up holding a job that no longer exists.
 */

import { Injectable, Logger } from "@nestjs/common";
import { Pool } from "pg";
import { assertTransition, type Actor, type RequestStatus } from "@roadhelp/shared";

export interface AcceptanceOutcome {
  readonly won: boolean;
  readonly requestId: string | null;
  /** Why the attempt lost, for the caller's 409 body. */
  readonly reason?:
    | "offer_not_open"
    | "request_already_accepted"
    | "request_not_searchable"
    | "request_vanished";
}

const LOCK_REQUEST_SQL = `SELECT status FROM service_requests WHERE id = $1 FOR UPDATE`;

const ACCEPT_OFFER_SQL = `
  UPDATE offers SET status = 'ACCEPTED', responded_at = now()
  WHERE id = $1 AND provider_id = $2 AND status = 'OFFERED'
  RETURNING request_id
`;

const EXPIRE_SIBLINGS_SQL = `
  UPDATE offers SET status = 'EXPIRED', responded_at = now()
  WHERE request_id = $1 AND status = 'OFFERED' AND id <> $2
`;

const INSERT_HISTORY_SQL = `
  INSERT INTO request_status_history (request_id, from_status, to_status, actor_id, actor_role, reason)
  VALUES ($1, $2, $3, $4, $5, $6)
`;

/** The request statuses from which an offer may be accepted. */
const ACCEPTABLE: readonly RequestStatus[] = ["OFFERED", "SEARCHING"];

@Injectable()
export class AcceptanceService {
  private readonly logger = new Logger(AcceptanceService.name);

  constructor(private readonly pool: Pool) {}

  /**
   * Attempt to win a job. Returns `won: false` with a reason when another actor did.
   *
   * This is the method the concurrency integration test attacks with two simultaneous connections.
   */
  async attempt(offerId: string, providerId: string, actor: Actor): Promise<AcceptanceOutcome> {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");

      const offer = await client.query<{ request_id: string }>(
        `SELECT request_id FROM offers WHERE id = $1 AND provider_id = $2 FOR UPDATE`,
        [offerId, providerId],
      );
      const requestId = offer.rows[0]?.request_id;
      if (requestId === undefined) {
        await client.query("ROLLBACK");
        return { won: false, requestId: null, reason: "offer_not_open" };
      }

      // The guarded OFFER update comes first: its row count is the race, and it must be decided
      // before anything else. Checking the request first would report "request_already_accepted" to
      // a caller whose offer was already taken, which is the wrong reason for the wrong failure.
      const accepted = await client.query<{ request_id: string }>(ACCEPT_OFFER_SQL, [
        offerId,
        providerId,
      ]);
      if ((accepted.rowCount ?? 0) === 0) {
        await client.query("ROLLBACK");
        return { won: false, requestId, reason: "offer_not_open" };
      }

      // Lock the request for the rest of the transaction; a concurrent cancel or acceptance blocks.
      const locked = await client.query<{ status: RequestStatus }>(LOCK_REQUEST_SQL, [requestId]);
      const current = locked.rows[0]?.status;
      if (current === undefined) {
        await client.query("ROLLBACK");
        return { won: false, requestId, reason: "request_vanished" };
      }

      if (!ACCEPTABLE.includes(current)) {
        await client.query("ROLLBACK");
        return {
          won: false,
          requestId,
          reason: current === "ACCEPTED" ? "request_already_accepted" : "request_not_searchable",
        };
      }

      // Legal-transition check inside the transaction, so an illegal move cannot be committed.
      assertTransition(current, "ACCEPTED", actor);

      await client.query(
        `UPDATE service_requests SET status = 'ACCEPTED', updated_at = now(), version = version + 1 WHERE id = $1`,
        [requestId],
      );
      await client.query(EXPIRE_SIBLINGS_SQL, [requestId, offerId]);
      await client.query(INSERT_HISTORY_SQL, [
        requestId,
        current,
        "ACCEPTED",
        null,
        actor,
        "provider accepted",
      ]);

      await client.query("COMMIT");
      this.logger.debug(`request ${requestId} accepted by provider ${providerId}`);
      return { won: true, requestId };
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }
}
