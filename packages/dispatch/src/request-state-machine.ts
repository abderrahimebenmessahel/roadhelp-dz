/**
 * The request state machine, persisted.
 *
 * The rule it enforces (docs/ARCHITECTURE.md §4, ADR-0015): a request has ONLY legal transitions, and
 * every illegal one throws. The shared package owns the transition table; this module owns the
 * persistence, so a transition is a single guarded `UPDATE` that either commits exactly one row or
 * commits nothing.
 *
 * Why the transition is a SQL `WHERE` and not a read-then-write in TypeScript: two processes — the API
 * and the worker's offer-expiry timer — can both try to accept the same request at the same moment. A
 * read-then-write has a window between them; a `UPDATE ... WHERE status = $from` does not.
 */

import type pg from "pg";
import { assertTransition, type Actor, type RequestStatus } from "@roadhelp/shared";

export interface TransitionResult {
  readonly changed: boolean;
  readonly from: RequestStatus | null;
  readonly to: RequestStatus;
  readonly rowsAffected: number;
}

/** The SQL that performs one guarded transition and appends the history row. */
const TRANSITION_SQL = `
  WITH previous AS (
    SELECT status FROM service_requests WHERE id = $1 FOR UPDATE
  ),
  updated AS (
    UPDATE service_requests
       SET status = $2, updated_at = now(), version = version + 1
     WHERE id = $1 AND status = $3
    RETURNING id, status, customer_id, tariff_version_id, price_snapshot, version
  )
  INSERT INTO request_status_history (request_id, from_status, to_status, actor_id, actor_role, reason)
  SELECT $1, (SELECT status FROM previous), $2, $4, $5, $6
   WHERE EXISTS (SELECT 1 FROM updated)
`;

/**
 * The query surface both a pool and a dedicated client satisfy.
 *
 * Declared here instead of importing `pg`'s own union because the only thing this module needs is
 * `query`: a `Pool` checks out a connection per call, while a `PoolClient` runs inside a transaction
 * a caller already opened. Acceptance (ADR-0015) needs the second, and it must not have to reach
 * around the repo to get it.
 */
export type QueryRunner = {
  query<R extends pg.QueryResultRow = pg.QueryResultRow>(
    queryText: string,
    values?: readonly unknown[],
  ): Promise<pg.QueryResult<R>>;
};

export class RequestStateMachine {
  constructor(private readonly pool: pg.Pool) {}

  /**
   * Attempt one transition.
   *
   * Returns `{ changed: false }` when another actor moved the request first, which is the honest
   * answer — the caller then decides what to do (re-dispatch, return 409, escalate) rather than
   * being told it succeeded when it did not.
   *
   * The legality check runs BEFORE the SQL, so an illegal transition throws a domain error instead
   * of being rejected by the database with a less useful message.
   *
   * `executor` lets the caller run the transition inside a transaction it already opened (the
   * acceptance path locks the request row, and the transition must happen under that same lock).
   */
  async transition(
    requestId: string,
    to: RequestStatus,
    actor: { readonly id: string | null; readonly role: Actor },
    options: { readonly from?: RequestStatus; readonly reason?: string } = {},
    executor: QueryRunner = this.pool,
  ): Promise<TransitionResult> {
    const current = options.from ?? (await this.statusOf(requestId));
    if (current === null) {
      throw new Error(
        `no request with id ${requestId}; a transition on a missing request is a bug`,
      );
    }
    // Throws a domain error naming the legal targets if the pair is not in the shared table.
    assertTransition(current, to, actor.role);

    const result = await executor.query(TRANSITION_SQL, [
      requestId,
      to,
      current,
      actor.id,
      actor.role,
      options.reason ?? null,
    ]);

    const changed = (result.rowCount ?? 0) > 0;
    return { changed, from: changed ? current : null, to, rowsAffected: result.rowCount ?? 0 };
  }

  /** The current status, or null when the request does not exist. */
  async statusOf(requestId: string): Promise<RequestStatus | null> {
    const result = await this.pool.query("SELECT status FROM service_requests WHERE id = $1", [
      requestId,
    ]);
    const status = (result.rows[0] as Record<string, unknown> | undefined)?.["status"];
    return typeof status === "string" ? (status as RequestStatus) : null;
  }

  /**
   * Insert the opening history row for a request.
   *
   * A request's timeline starts with its creation; without this first row a dispute would begin with
   * a transition whose `from_status` is null and the customer would have nothing to point at.
   *
   * `executor` lets the caller write the row in the same transaction as the request itself, so a
   * request can never exist without its opening history entry.
   */
  async recordCreation(
    requestId: string,
    actorId: string | null,
    executor: QueryRunner = this.pool,
  ): Promise<void> {
    await executor.query(
      `INSERT INTO request_status_history (request_id, from_status, to_status, actor_id, actor_role)
       VALUES ($1, 'DRAFT', 'DRAFT', $2, 'CUSTOMER')`,
      [requestId, actorId],
    );
  }

  /** The timeline a customer reads, oldest first. */
  async timeline(requestId: string): Promise<
    readonly {
      readonly from: RequestStatus | null;
      readonly to: RequestStatus;
      readonly at: Date;
      readonly reason: string | null;
    }[]
  > {
    const result = await this.pool.query(
      `SELECT from_status, to_status, created_at, reason
         FROM request_status_history WHERE request_id = $1 ORDER BY created_at ASC, id ASC`,
      [requestId],
    );
    return (result.rows as Record<string, unknown>[]).map((row) => ({
      from: (row["from_status"] as RequestStatus | null) ?? null,
      to: row["to_status"] as RequestStatus,
      at: new Date(String(row["created_at"])),
      reason: (row["reason"] as string | null) ?? null,
    }));
  }
}
