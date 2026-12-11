/**
 * The acceptance path — the one place a job is won.
 *
 * ADR-0015, in one transaction:
 *   1. read which request the offer belongs to (no lock yet),
 *   2. lock the REQUEST row,
 *   3. accept the offer only if it is still OFFERED,
 *   4. transition the request to ACCEPTED,
 *   5. expire every sibling offer so a late acceptance has nothing to accept,
 *   6. append the history row naming the provider who accepted.
 *
 * Why a single transaction matters: three of those six steps can race with three other actors (the
 * customer cancelling, another provider accepting, the offer timer expiring). Splitting them across
 * statements — or across HTTP requests — is exactly how a job gets double-booked and how a provider
 * ends up holding a job that no longer exists.
 *
 * WHY THE REQUEST IS LOCKED BEFORE THE OFFER (found by review): the original order locked the offer
 * first, then the request, then updated the sibling offers. Two providers accepting two different
 * offers of the SAME request — the actual race this file exists for — deadlocked on that order: A
 * held offer-A and waited for the request, B held offer-B and waited for the request... and A then
 * waited for offer-B. PostgreSQL aborts one with SQLSTATE 40P01 and the loser saw a 500 instead of
 * the 409 the API contract promises. Locking in a fixed order (request, then offers) makes the cycle
 * impossible, and 40P01 is still handled explicitly because a deadlock can come from anywhere.
 */

import type { Pool } from "pg";
import {
  PROVIDER_HELD_STATUSES,
  REQUEST_STATUSES,
  canTransition,
  type Actor,
  type RequestStatus,
} from "@roadhelp/shared";
import type { QueryRunner, RequestStateMachine } from "./request-state-machine.js";

export interface AcceptanceOutcome {
  readonly won: boolean;
  readonly requestId: string | null;
  /**
   * True when this is a REPEAT accept from the provider who already holds the job, not a new win.
   *
   * A double tap must answer with the same job, not with "another provider took it": the job is
   * already this provider's, and the state machine never ran a second transition. The caller uses
   * this to skip the duplicate socket announcement.
   */
  readonly idempotent?: boolean;
  /** Why the attempt lost, for the caller's 409 body. */
  readonly reason?:
    | "offer_not_open"
    | "request_already_accepted"
    | "request_not_searchable"
    | "request_vanished";
}

/** A plain read of the offer, before any lock is taken. */
const OFFER_REQUEST_SQL = `
  SELECT request_id FROM offers WHERE id = $1 AND provider_id = $2
`;

const LOCK_REQUEST_SQL = `SELECT status FROM service_requests WHERE id = $1 FOR UPDATE`;

/**
 * The provider's eligibility, taken as a SHARE lock.
 *
 * The guarded UPDATE below re-reads the same conditions, but a plain read could pass under READ
 * COMMITTED just before an administrator's suspension commits: the admin locks the provider row FOR
 * UPDATE, cancels only `OFFERED` offers, and an acceptance that committed first would leave a
 * SUSPENDED provider holding an ACCEPTED job. `FOR SHARE` conflicts with that `FOR UPDATE`, so the
 * two decisions serialise — either the acceptance wins (the job is held, which suspension keeps on
 * purpose) or the suspension wins and this returns no row (Phase 5 security audit, MEDIUM).
 */
const LOCK_PROVIDER_SQL = `
  SELECT 1 FROM providers
   WHERE id = $1 AND status = 'VERIFIED' AND is_online = true
   FOR SHARE
`;

/**
 * The guarded acceptance.
 *
 * The third condition is the one a review almost missed: candidacy is filtered to VERIFIED providers
 * when the offer is CREATED, but an offer lives for its timeout (45 s by default), and a provider
 * suspended inside that window could otherwise win the job anyway. Checking the provider's row here,
 * inside the transaction, is what makes "the job route re-checks provider status on every transition"
 * (`docs/SECURITY.md` §3-E) a database fact rather than a comment.
 */
const ACCEPT_OFFER_SQL = `
  UPDATE offers SET status = 'ACCEPTED', responded_at = now()
  WHERE id = $1 AND provider_id = $2 AND status = 'OFFERED'
    AND EXISTS (
      SELECT 1 FROM providers p
      WHERE p.id = $2 AND p.status = 'VERIFIED' AND p.is_online = true
    )
  RETURNING request_id
`;

/** The offer's own status, read only when the guarded UPDATE did not win. */
const OFFER_STATUS_SQL = `
  SELECT status FROM offers WHERE id = $1 AND provider_id = $2
`;

const EXPIRE_SIBLINGS_SQL = `
  UPDATE offers SET status = 'EXPIRED', responded_at = now()
  WHERE request_id = $1 AND status = 'OFFERED' AND id <> $2
`;

const PROVIDER_USER_SQL = `SELECT user_id FROM providers WHERE id = $1`;

/** PostgreSQL errors that mean "someone else holds the row", not "the input was wrong". */
const RACE_CODES: ReadonlySet<string> = new Set(["40P01", "55P03"]);

/** How many times a lost race is retried before the caller is told it lost. */
export const MAX_RACE_RETRIES = 2;

/** True when the error is a row-level race, so the attempt may be retried rather than reported. */
function isLostRace(error: unknown): boolean {
  const code = (error as { code?: unknown }).code;
  return typeof code === "string" && RACE_CODES.has(code);
}

/**
 * The request statuses from which an offer may be accepted, derived from the shared state machine
 * rather than hand-listed here.
 *
 * The hand-written list once contained SEARCHING, which the machine forbids as a source of ACCEPTED,
 * so an acceptance in that state threw `InvalidStateTransitionError` and surfaced as a 500 — an
 * internal error for a client that simply lost a race. Deriving it from every status makes the two
 * definitions one, so a status the machine adds is honoured here without a second edit.
 */
const ACCEPTABLE: readonly RequestStatus[] = REQUEST_STATUSES.filter((status) =>
  canTransition(status, "ACCEPTED"),
);

export class AcceptanceService {
  constructor(
    private readonly pool: Pool,
    private readonly state: RequestStateMachine,
  ) {}

  /**
   * Attempt to win a job. Returns `won: false` with a reason when another actor did.
   *
   * This is the method the concurrency integration test attacks with two simultaneous acceptances of
   * two different offers on one request.
   *
   * A deadlock (SQLSTATE 40P01) or a lock timeout (55P03) is a LOST RACE, not a broken request: the
   * attempt is retried under the same guards, and once the budget is spent the caller is told it lost
   * (`offer_not_open`, the 409 the API contract promises) rather than being shown a deadlock message
   * that means nothing to a provider on a 3G connection.
   */
  async attempt(
    offerId: string,
    providerId: string,
    actor: Actor,
    attempt = 1,
  ): Promise<AcceptanceOutcome> {
    try {
      return await this.attemptOnce(offerId, providerId, actor);
    } catch (error) {
      if (!isLostRace(error)) throw error;
      if (attempt >= MAX_RACE_RETRIES) {
        return { won: false, requestId: null, reason: "offer_not_open" };
      }
      return this.attempt(offerId, providerId, actor, attempt + 1);
    }
  }

  private async attemptOnce(
    offerId: string,
    providerId: string,
    actor: Actor,
  ): Promise<AcceptanceOutcome> {
    // Only a provider wins a job. A customer, an admin or a system actor reaching this path is a bug,
    // and it fails closed rather than being silently coerced into "PROVIDER".
    if (actor !== "PROVIDER") {
      throw new Error(`only a PROVIDER may accept an offer, received actor "${actor}"`);
    }

    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");

      // 1. Which request does this offer belong to? No lock: if the offer is gone or belongs to
      // somebody else there is nothing to lock.
      const offered = await client.query<{ request_id: string }>(OFFER_REQUEST_SQL, [
        offerId,
        providerId,
      ]);
      const requestId = offered.rows[0]?.request_id;
      if (requestId === undefined) {
        await client.query("ROLLBACK");
        return { won: false, requestId: null, reason: "offer_not_open" };
      }

      // 2. The request row, FIRST, so every transaction here takes the same locks in the same order.
      const locked = await client.query<{ status: RequestStatus }>(LOCK_REQUEST_SQL, [requestId]);
      const current = locked.rows[0]?.status;
      if (current === undefined) {
        await client.query("ROLLBACK");
        return { won: false, requestId, reason: "request_vanished" };
      }

      // 3. The provider's row, as a SHARE lock: this is what serialises acceptance against a
      // concurrent suspension (which takes FOR UPDATE on the same row). No row means the provider is
      // no longer eligible and the offer is a lost race, not an accepted job.
      const eligible = await client.query(LOCK_PROVIDER_SQL, [providerId]);
      if ((eligible.rowCount ?? 0) === 0) {
        await client.query("ROLLBACK");
        return { won: false, requestId, reason: "offer_not_open" };
      }

      // 4. The guarded update: its row count IS the race. Under the request lock, a concurrent
      // acceptance of a sibling offer cannot be mid-flight.
      const accepted = await client.query<{ request_id: string }>(ACCEPT_OFFER_SQL, [
        offerId,
        providerId,
      ]);
      if ((accepted.rowCount ?? 0) === 0) {
        // A repeat accept from the provider who ALREADY holds this job is the idempotent success a
        // double tap must get. The guarded UPDATE refuses it because the offer is no longer OFFERED,
        // but the request still being held by the same provider is the proof that this caller owns
        // the job. A different provider's offer is still a lost race below — the invariant that the
        // two cannot both win is untouched, because no second transition is attempted.
        const mine = await client.query<{ status: string }>(OFFER_STATUS_SQL, [
          offerId,
          providerId,
        ]);
        if (mine.rows[0]?.status === "ACCEPTED" && PROVIDER_HELD_STATUSES.has(current)) {
          await client.query("ROLLBACK");
          return { won: true, requestId, idempotent: true };
        }
        await client.query("ROLLBACK");
        return { won: false, requestId, reason: "offer_not_open" };
      }

      // 5. The status must be one the state machine accepts ACCEPTED from. A request that was
      // cancelled, or already accepted by a provider who won the last round, is a lost race with a
      // named reason — never a 500.
      if (!ACCEPTABLE.includes(current)) {
        await client.query("ROLLBACK");
        return {
          won: false,
          requestId,
          reason: current === "ACCEPTED" ? "request_already_accepted" : "request_not_searchable",
        };
      }

      // 6. Who is accepting? Read from the database, not from the token: the timeline must name the
      // provider whose user accepted, which is the evidence a dispute is argued with.
      const providerUserId = await this.providerUserId(client, providerId);
      if (providerUserId === null) {
        await client.query("ROLLBACK");
        return { won: false, requestId, reason: "offer_not_open" };
      }

      // 7. The transition and its history row, in this transaction, under this lock.
      const moved = await this.state.transition(
        requestId,
        "ACCEPTED",
        { id: providerUserId, role: "PROVIDER" },
        { from: current, reason: "provider accepted" },
        client,
      );
      if (!moved.changed) {
        // Unreachable while this transaction holds the request row lock, so the row cannot have moved
        // under us — but a caller must get the 409 the API contract promises, never a 500, and the
        // rollback is what keeps the offer update from standing alone.
        await client.query("ROLLBACK");
        return { won: false, requestId, reason: "request_not_searchable" };
      }

      await client.query(EXPIRE_SIBLINGS_SQL, [requestId, offerId]);

      await client.query("COMMIT");
      return { won: true, requestId };
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }

  /**
   * The accepting provider's user id, or null when that provider no longer exists.
   *
   * A deleted provider mid-transaction means the offer should never have been OFFERED, so it is
   * treated exactly like an offer that is no longer open rather than trusted from the caller.
   */
  private async providerUserId(client: QueryRunner, providerId: string): Promise<string | null> {
    const result = await client.query<{ user_id: string }>(PROVIDER_USER_SQL, [providerId]);
    return result.rows[0]?.user_id ?? null;
  }
}
