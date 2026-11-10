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

import { Injectable, Logger } from "@nestjs/common";
import pg from "pg";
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

@Injectable()
export class RequestStateMachineRepo {
  private readonly logger = new Logger(RequestStateMachineRepo.name);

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
   */
  async transition(
    requestId: string,
    to: RequestStatus,
    actor: { readonly id: string | null; readonly role: Actor },
    options: { readonly from?: RequestStatus; readonly reason?: string } = {},
  ): Promise<TransitionResult> {
    const current = options.from ?? (await this.statusOf(requestId));
    if (current === null) {
      throw new Error(
        `no request with id ${requestId}; a transition on a missing request is a bug`,
      );
    }
    // Throws a domain error naming the legal targets if the pair is not in the shared table.
    assertTransition(current, to, actor.role);

    const result = await this.pool.query(TRANSITION_SQL, [
      requestId,
      to,
      current,
      actor.id,
      actor.role,
      options.reason ?? null,
    ]);

    const changed = (result.rowCount ?? 0) > 0;
    if (!changed) {
      this.logger.debug(
        `request ${requestId}: ${current} -> ${to} was superseded by another actor before this UPDATE landed`,
      );
    }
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
   */
  async recordCreation(requestId: string, actorId: string | null): Promise<void> {
    await this.pool.query(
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

  /**
   * The guarded acceptance that makes ADR-0015 a database fact rather than an application hope.
   *
   * A caller who gets `changed: false` lost the race; whoever got `true` holds the job. The partial
   * unique index `offers_one_accepted_per_request` is the backstop if this `WHERE` is ever weakened.
   */
  async acceptOffer(
    offerId: string,
    providerId: string,
  ): Promise<{ won: boolean; requestId: string | null }> {
    const updated = await this.pool.query(
      `UPDATE offers SET status = 'ACCEPTED', responded_at = now()
       WHERE id = $1 AND provider_id = $2 AND status = 'OFFERED'
       RETURNING request_id`,
      [offerId, providerId],
    );
    const requestId = (updated.rows[0] as Record<string, unknown> | undefined)?.["request_id"];
    if (requestId === undefined) {
      return { won: false, requestId: null };
    }
    return { won: true, requestId: String(requestId) };
  }
}
