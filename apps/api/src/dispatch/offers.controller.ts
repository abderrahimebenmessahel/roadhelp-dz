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
 *
 * The id in the path is validated before it reaches the database, like the request ids: a non-uuid
 * would otherwise reach PostgreSQL, raise 22P02, and come back as a 500 — a route that says "the
 * server is broken" about a client typo (AGENTS.md §2.7).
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
import { RealtimeGateway } from "../realtime/realtime.gateway.js";
import { ACCEPTANCE_SERVICE } from "./tokens.js";
import { parseDeclineOffer, parseRequestId } from "./request.schemas.js";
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
    @Inject(RealtimeGateway) private readonly realtime: RealtimeGateway,
  ) {}

  /**
   * Accept an offer.
   *
   * 200 carries the request the provider now holds. 409 is `offer_already_taken` — the same body for
   * "another provider won" and "your offer expired while you were reading it", because a client that
   * can distinguish them can also be told how to retry into a race.
   *
   * The winner's acceptance is announced to the request's room on the socket. Without it the
   * customer's timeline would sit at "searching" until their app happened to reconnect and re-sync,
   * and the ETA the dispatch engine already computed for this provider would never reach them.
   */
  @Post(":id/accept")
  @HttpCode(OK)
  @RateLimit(DECIDE_PER_MINUTE, 60)
  async accept(
    @Param("id") rawOfferId: string,
    @CurrentCaller() caller: Caller | null,
  ): Promise<unknown> {
    const user = requireCaller(caller);
    const providerId = await this.providerIdFor(user.userId, user.role);
    const offerId = parseRequestId(rawOfferId);

    const outcome = await this.acceptance.attempt(offerId, providerId, "PROVIDER");
    if (!outcome.won) {
      throw new DomainError("offer_already_taken", reasonMessage(outcome.reason), {
        reason: outcome.reason,
      });
    }

    const request = await this.pool.query<{
      id: string;
      status: string;
      lat: number;
      lng: number;
      destination_lat: number | null;
      destination_lng: number | null;
    }>(
      `SELECT id, status,
              ST_Y(pickup::geometry) AS lat, ST_X(pickup::geometry) AS lng,
              ST_Y(destination::geometry) AS destination_lat,
              ST_X(destination::geometry) AS destination_lng
         FROM service_requests WHERE id = $1`,
      [outcome.requestId],
    );
    const row = request.rows[0];

    // The ETA dispatch already computed for this provider is the one that decided the ranking, so it
    // is the one the customer is told — never a number recomputed for the screen.
    const offered = await this.pool.query<{ eta_s: number | null }>(
      "SELECT eta_s FROM offers WHERE id = $1",
      [offerId],
    );
    const eta = offered.rows[0]?.eta_s ?? null;

    // A repeat accept is answered with the same job but announces nothing twice: the customer's
    // timeline already heard the first acceptance, and a duplicate event would say the job moved
    // again. `outcome.idempotent` is the engine's own word for it.
    if (outcome.idempotent !== true) {
      this.realtime.emitToRequest(String(outcome.requestId), "status.changed", {
        requestId: String(outcome.requestId),
        to: "ACCEPTED",
        at: new Date().toISOString(),
      });
      if (eta !== null && eta > 0) {
        this.realtime.emitToRequest(String(outcome.requestId), "eta.updated", {
          requestId: String(outcome.requestId),
          etaSeconds: eta,
        });
      }
    }

    return {
      requestId: outcome.requestId,
      status: row?.status ?? "ACCEPTED",
      // EXACT after acceptance: the provider now holds the job and must drive to the door.
      pickup: row === undefined ? null : { lat: Number(row.lat), lng: Number(row.lng) },
      destination:
        row?.destination_lat === null || row?.destination_lat === undefined
          ? null
          : { lat: Number(row.destination_lat), lng: Number(row.destination_lng) },
    };
  }

  /** Decline an offer. The provider is free for the next request immediately. */
  @Post(":id/decline")
  @HttpCode(OK)
  @RateLimit(DECIDE_PER_MINUTE, 60)
  async decline(
    @Param("id") rawOfferId: string,
    @Body() body: unknown,
    @CurrentCaller() caller: Caller | null,
  ): Promise<unknown> {
    const user = requireCaller(caller);
    const providerId = await this.providerIdFor(user.userId, user.role);
    const offerId = parseRequestId(rawOfferId);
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
