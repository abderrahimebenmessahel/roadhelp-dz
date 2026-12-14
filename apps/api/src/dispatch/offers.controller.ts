/**
 * The provider's offer surface (docs/API-DESIGN.md §4, ADR-0017).
 *
 *   POST /v1/offers/{id}/accept-reference  submit the reference price; the customer decides
 *   POST /v1/offers/{id}/propose           submit a whole-dinar price inside the offer's band
 *   POST /v1/offers/{id}/withdraw          withdraw the active proposal until the customer selects
 *   POST /v1/offers/{id}/decline           refuse the offer, releasing the provider
 *
 * The old `/accept` route is GONE, not kept as an alias: silently turning "accept and start driving"
 * into "submit a proposal and wait" would tell a driver they have a job they do not have. A client
 * built before the pricing change gets a 404 and must be updated.
 *
 * Exactly one proposal becomes the job, and that decision is in `ProposalService.select`, under a
 * request row lock. This controller proves who is calling and turns a lost race into the 409 the
 * contract promises.
 */

import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Inject,
  Param,
  Post,
  UseGuards,
} from "@nestjs/common";
import pg from "pg";
import { DomainError } from "@roadhelp/shared";
import type { ProposalService, SelectionOutcome } from "@roadhelp/dispatch";
import { CurrentCaller, requireCaller } from "../audit/caller.decorator.js";
import type { Caller } from "../audit/audit-log.service.js";
import { PG_POOL } from "../app.tokens.js";
import { RealtimeGateway } from "../realtime/realtime.gateway.js";
import { PROPOSAL_SERVICE } from "./tokens.js";
import { parseDeclineOffer, parseProposalPrice, parseRequestId } from "./request.schemas.js";
import { RateLimit, RateLimitGuard } from "./rate-limit.guard.js";

const OK = HttpStatus.OK;

/** Answering an offer is the route a provider taps repeatedly, so it has a real budget. */
const DECIDE_PER_MINUTE = 20;

@Controller("offers")
@UseGuards(RateLimitGuard)
export class OffersController {
  constructor(
    @Inject(PROPOSAL_SERVICE) private readonly proposals: ProposalService,
    @Inject(PG_POOL) private readonly pool: pg.Pool,
    @Inject(RealtimeGateway) private readonly realtime: RealtimeGateway,
  ) {}

  /** ACCEPT_REFERENCE: the provider takes the reference price and waits for the customer. */
  @Post(":id/accept-reference")
  @HttpCode(OK)
  @RateLimit(DECIDE_PER_MINUTE, 60)
  async acceptReference(
    @Param("id") rawOfferId: string,
    @CurrentCaller() caller: Caller | null,
  ): Promise<unknown> {
    return this.answer(rawOfferId, caller, null);
  }

  /** PROPOSE: a whole-dinar price inside the band snapshotted on the offer. */
  @Post(":id/propose")
  @HttpCode(OK)
  @RateLimit(DECIDE_PER_MINUTE, 60)
  async propose(
    @Param("id") rawOfferId: string,
    @Body() body: unknown,
    @CurrentCaller() caller: Caller | null,
  ): Promise<unknown> {
    return this.answer(rawOfferId, caller, parseProposalPrice(body));
  }

  /** Withdraw the active proposal, until the customer has selected it. */
  @Post(":id/withdraw")
  @HttpCode(OK)
  @RateLimit(DECIDE_PER_MINUTE, 60)
  async withdraw(
    @Param("id") rawOfferId: string,
    @CurrentCaller() caller: Caller | null,
  ): Promise<unknown> {
    const user = requireCaller(caller);
    const providerId = await this.providerIdFor(user.userId, user.role);
    const offerId = parseRequestId(rawOfferId);
    await this.proposals.withdraw(offerId, providerId);
    return { offerId, status: "WITHDRAWN" };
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

    const result = await this.pool.query(
      `UPDATE offers SET status = 'DECLINED', responded_at = now()
       WHERE id = $1 AND provider_id = $2 AND status = 'OFFERED'`,
      [offerId, providerId],
    );
    if ((result.rowCount ?? 0) === 0) {
      throw new DomainError(
        "offer_already_taken",
        "This offer is no longer open: it was answered, declined or expired.",
        { reason: "offer_not_open" },
      );
    }
    return { offerId, status: "DECLINED" };
  }

  /** The active proposal of this provider, for the "waiting for the customer" screen. */
  @Get(":id/proposal")
  @RateLimit(DECIDE_PER_MINUTE, 60)
  async proposal(
    @Param("id") rawOfferId: string,
    @CurrentCaller() caller: Caller | null,
  ): Promise<unknown> {
    const user = requireCaller(caller);
    const providerId = await this.providerIdFor(user.userId, user.role);
    const offerId = parseRequestId(rawOfferId);
    const proposal = await this.proposals.activeProposal(offerId);
    if (proposal === null || proposal.providerId !== providerId) {
      throw new DomainError("not_found", "no active proposal for this offer");
    }
    return proposal;
  }

  private async answer(
    rawOfferId: string,
    caller: Caller | null,
    priceDzd: number | null,
  ): Promise<unknown> {
    const user = requireCaller(caller);
    const providerId = await this.providerIdFor(user.userId, user.role);
    const offerId = parseRequestId(rawOfferId);

    const outcome = await this.proposals.submit(offerId, providerId, priceDzd, "PROVIDER");

    // The customer may have set a maximum budget before this proposal existed. The auto-selection
    // runs through the same locked path as a manual tap; a request already selected by somebody else
    // is not an error for THIS proposal's caller, it is a result.
    const auto = await this.proposals.autoSelect(outcome.proposal.requestId).catch((error) => {
      if (error instanceof DomainError && error.code === "conflict") return null;
      throw error;
    });
    this.realtime.emitToRequest(outcome.proposal.requestId, "proposals.changed", {
      requestId: outcome.proposal.requestId,
      at: new Date().toISOString(),
    });
    if (auto !== null) {
      this.announceSelection(auto);
    }

    const selected = auto?.proposalId === outcome.proposal.proposalId;
    return {
      offerId,
      requestId: outcome.proposal.requestId,
      proposal: outcome.proposal,
      // The provider app uses this to move from the offer card to "waiting for the customer" without
      // pretending the job is theirs. `selected` is only true when THIS provider won.
      waiting: auto === null,
      selected,
      result: auto === null ? null : selected ? "SELECTED" : "LOST",
    };
  }

  /** The selection is announced to the customer's room and, separately, to the chosen provider. */
  announceSelection(selection: SelectionOutcome): void {
    this.realtime.emitToRequest(selection.requestId, "status.changed", {
      requestId: selection.requestId,
      to: "ACCEPTED",
      at: new Date().toISOString(),
    });
    this.realtime.emitToProvider(selection.providerId, "offer.selected", {
      offerId: selection.offerId,
      requestId: selection.requestId,
      priceMinor: selection.priceMinor,
    });
  }

  /**
   * The provider row behind a caller, or a 403.
   *
   * Read from the database, never from the token: a JWT names a user, and the provider a user drives
   * is a database fact that can change while the token is still valid.
   */
  private async providerIdFor(userId: string, role: string): Promise<string> {
    if (role !== "PROVIDER") {
      throw new DomainError("forbidden", "only a PROVIDER may answer an offer");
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
