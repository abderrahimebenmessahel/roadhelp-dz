/**
 * Which provider row a caller is, and may it act at all.
 *
 * This exists as ONE function because three controllers ask the same question — the offers and job
 * surface, the earnings history, the staging suggestions — and a private copy in each of them is
 * three places for a scope check to drift. A scope check that drifts is an authorization bug, and
 * authorization is not a place to be original.
 *
 * The rule it enforces: the provider a caller IS is a DATABASE fact, read with the caller's user id.
 * A token names a user; which provider that user drives is a row, and the row can be suspended while
 * the token is still valid — so the read happens per request and the status is checked here, not
 * when the token was minted.
 */

import type pg from "pg";
import { DomainError } from "@roadhelp/shared";

/** What the caller's provider row looks like, as far as scope is concerned. */
interface ProviderRow {
  readonly id: string;
  readonly status: string;
}

const PROVIDER_ROW_SQL = "SELECT id, status FROM providers WHERE user_id = $1";

/**
 * The provider id behind a caller, or a 403 naming the real problem.
 *
 * Three answers, deliberately distinct, because a client that cannot tell them apart cannot fix
 * itself: not a provider at all (a customer calling a provider route), no provider row (the account
 * exists but no provider does), and a provider who is not VERIFIED (docs/API-DESIGN.md §2 — a
 * PENDING or SUSPENDED provider may not see or answer jobs).
 */
export async function providerIdFor(pool: pg.Pool, userId: string, role: string): Promise<string> {
  if (role !== "PROVIDER") {
    throw new DomainError("forbidden", "only a PROVIDER may use this route");
  }
  const result = await pool.query<ProviderRow>(PROVIDER_ROW_SQL, [userId]);
  const row = result.rows[0];
  if (row === undefined) {
    throw new DomainError("forbidden", "this account is not registered as a provider");
  }
  if (row.status !== "VERIFIED") {
    throw new DomainError(
      "provider_not_verified",
      "this provider has not been verified, so it may not see or answer jobs",
    );
  }
  return row.id;
}
