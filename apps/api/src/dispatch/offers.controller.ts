/**
 * The provider's offer surface (docs/API-DESIGN.md §4).
 *
 *   POST /v1/offers/{id}/accept   200 to exactly one caller, 409 to everyone else (ADR-0015)
 *   POST /v1/offers/{id}/decline   releases the provider for other jobs
 *
 * The rule that overrides everything else in this file: TWO PROVIDERS MUST NEVER ACCEPT THE SAME JOB.
 * The acceptance itself is one guarded UPDATE inside one transaction in `AcceptanceService`; this
 * route's job is to prove who is calling and to translate a lost race into the 409 the contract
 * promises, never into a 500 that means nothing to a provider on a 3G connection.
 */

import {
  Body,
  Controller,
  HttpCode,
  HttpStatus,
  Inject,
  Param,
  Post,
  UseGuards,
} from "@nestjs/common";
import pg from "pg";
import { DomainError } from "@roadhelp/shared";
import type { AcceptanceService } from "@roadhelp/dispatch";
import { CurrentCaller, requireCaller } from "../audit/caller.decorator.js";
import type { Caller } from "../audit/audit-log.service.js";
import { PG_POOL } from "../app.tokens.js";
import { ACCEPTANCE_SERVICE } from "./tokens.js";
import { parseDeclineOffer } from "./request.schemas.js";
import { RateLimit, RateLimitGuard } from "./rate-limit.guard.js";

const OK = HttpStatus.OK;

/** Accepting is the route a provider double-taps, so it has a real but generous budget. */
const DECIDE_PER_MINUTE = 20;

@Controller("offers")
@UseGuards(RateLimitGuard)
export class OffersController {
  constructor(
    @Inject(ACCEPTANCE_SERVICE) private readonly acceptance: AcceptanceService,
    @Inject(PG_POOL) private readonly pool: pg.Pool,
  ) {}

  /**
   * Accept an offer.
   *
   * 200 carries the request the provider now holds. 409 is `offer_already_taken` — the same body for
   * "another provider won" and "your offer expired while you were reading it", because a client that
   * can distinguish them can also be told how to retry into a race.
   */
  @Post(":id/accept")
  @HttpCode(OK)
  @RateLimit(DECIDE_PER_MINUTE, 60)
  async accept(
    @Param("id") offerId: string,
    @CurrentCaller() caller: Caller | null,
  ): Promise<unknown> {
    const user = requireCaller(caller);
    const providerId = await this.providerIdFor(user.userId, user.role);

    const outcome = await this.acceptance.attempt(offerId, providerId, "PROVIDER");
    if (!outcome.won) {
      throw new DomainError("offer_already_taken", reasonMessage(outcome.reason), {
        reason: outcome.reason,
      });
    }

    const request = await this.pool.query<{ id: string; status: string; lat: number; lng: number }>(
      `SELECT id, status, ST_Y(pickup::geometry) AS lat, ST_X(pickup::geometry) AS lng
         FROM service_requests WHERE id = $1`,
      [outcome.requestId],
    );
    const row = request.rows[0];
    return {
      requestId: outcome.requestId,
      status: row?.status ?? "ACCEPTED",
      pickup: row === undefined ? null : { lat: Number(row.lat), lng: Number(row.lng) },
    };
  }

  /** Decline an offer. The provider is free for the next request immediately. */
  @Post(":id/decline")
  @HttpCode(OK)
  @RateLimit(DECIDE_PER_MINUTE, 60)
  async decline(
    @Param("id") offerId: string,
    @Body() body: unknown,
    @CurrentCaller() caller: Caller | null,
  ): Promise<unknown> {
    const user = requireCaller(caller);
    const providerId = await this.providerIdFor(user.userId, user.role);
    parseDeclineOffer(body);

    // The guarded update is in the engine; a provider whose offer was already closed gets a 409
    // rather than a success that never happened.
    const result = await this.pool.query(
      `UPDATE offers SET status = 'DECLINED', responded_at = now()
       WHERE id = $1 AND provider_id = $2 AND status = 'OFFERED'`,
      [offerId, providerId],
    );
    if ((result.rowCount ?? 0) === 0) {
      throw new DomainError(
        "offer_already_taken",
        "This offer is no longer open: it was accepted, declined or expired.",
        { reason: "offer_not_open" },
      );
    }
    return { offerId, status: "DECLINED" };
  }

  /**
   * The provider row behind a caller, or a 403.
   *
   * Read from the database, never from the token: a JWT names a user, and the provider a user drives
   * is a database fact that can change while the token is still valid.
   */
  private async providerIdFor(userId: string, role: string): Promise<string> {
    if (role !== "PROVIDER") {
      throw new DomainError("forbidden", "only a PROVIDER may accept an offer");
    }
    const result = await this.pool.query<{ id: string }>(
      "SELECT id FROM providers WHERE user_id = $1",
      [userId],
    );
    const providerId = result.rows[0]?.id;
    if (providerId === undefined) {
      throw new DomainError("forbidden", "this account is not registered as a provider");
    }
    return providerId;
  }
}

/** The message a client sees for each lost-race reason. */
function reasonMessage(reason: string | undefined): string {
  switch (reason) {
    case "request_already_accepted":
      return "This job was accepted by another provider.";
    case "request_not_searchable":
      return "This job is no longer looking for a provider.";
    case "request_vanished":
      return "This job no longer exists.";
    default:
      return "This offer is no longer available: it was accepted, declined or expired.";
  }
}
