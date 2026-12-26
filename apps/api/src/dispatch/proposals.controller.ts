/**
 * The customer's side of a proposal-priced request (docs/API-DESIGN.md §3, ADR-0017).
 *
 *   GET  /v1/requests/{id}/proposals                 live proposals, reference, band, average
 *   POST /v1/requests/{id}/proposals/{pid}/select    select one; exactly one wins
 *   PUT  /v1/requests/{id}/budget                    a maximum budget, auto-selected deterministically
 *
 * Nothing here invents money. The reference comes from the request's frozen snapshot, the band from
 * the offer's snapshot, and every proposal from an offer_proposals row a provider created. The
 * customer never sends a price for a proposal; they only choose.
 */

import {
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  HttpStatus,
  Inject,
  Param,
  Post,
  Put,
  UseGuards,
} from "@nestjs/common";
import pg from "pg";
import {
  DEFAULT_PROPOSAL_MAX_BP,
  DEFAULT_PROPOSAL_MIN_BP,
  DomainError,
  highPriceThresholdMinor,
  isHighPriceProposal,
  orderProposalsForDisplay,
  proposalBounds,
  type ProblemType,
  type VehicleClass,
} from "@roadhelp/shared";
import {
  dispatchJobFor,
  type DispatchQueuePort,
  type ProposalService,
  type SelectionOutcome,
} from "@roadhelp/dispatch";
import type { Caller } from "../audit/audit-log.service.js";
import { CurrentCaller, requireCaller } from "../audit/caller.decorator.js";
import { ENV_TOKEN, PG_POOL } from "../app.tokens.js";
import { RealtimeGateway } from "../realtime/realtime.gateway.js";
import { DISPATCH_QUEUE, PROPOSAL_SERVICE } from "./tokens.js";
import type { Env } from "../config/env.schema.js";
import { idempotencyKeyFrom } from "./request.schemas.js";
import { RequestIdPipe } from "./request-id.pipe.js";
import { RateLimit, RateLimitGuard } from "./rate-limit.guard.js";
import type { MarketStatsService } from "../market/market.service.js";
import { MARKET_STATS } from "../market/tokens.js";

const OK = HttpStatus.OK;
const READ_PER_MINUTE = 120;
const DECIDE_PER_MINUTE = 30;

interface RequestPricing {
  readonly customer_id: string;
  readonly status: string;
  readonly problem_type: ProblemType;
  readonly vehicle_class: VehicleClass;
  readonly distance_m: number | null;
  readonly wilaya: string | null;
  readonly price_snapshot: {
    readonly totalMinor?: number;
    readonly currency?: string;
    readonly distanceMeters?: number;
    readonly capApplied?: boolean;
  };
  readonly max_budget_minor: number | null;
  readonly agreed_price_minor: number | null;
  readonly selected_offer_id: string | null;
}

@Controller("requests")
@UseGuards(RateLimitGuard)
export class ProposalsController {
  constructor(
    @Inject(PROPOSAL_SERVICE) private readonly proposals: ProposalService,
    @Inject(MARKET_STATS) private readonly market: MarketStatsService,
    @Inject(PG_POOL) private readonly pool: pg.Pool,
    @Inject(RealtimeGateway) private readonly realtime: RealtimeGateway,
    @Inject(ENV_TOKEN) private readonly env: Env,
    @Inject(DISPATCH_QUEUE) private readonly queue: DispatchQueuePort,
  ) {}

  /** The live list the customer chooses from. */
  @Get(":id/proposals")
  @RateLimit(READ_PER_MINUTE, 60)
  async list(
    @Param("id", RequestIdPipe) requestId: string,
    @CurrentCaller() caller: Caller | null,
  ): Promise<unknown> {
    const user = requireCaller(caller);
    const request = await this.owned(requestId, user.userId);
    const referenceMinor = request.price_snapshot.totalMinor ?? 0;
    if (!Number.isInteger(referenceMinor) || referenceMinor <= 0) {
      throw new Error(`request ${requestId} has no usable reference price in its snapshot`);
    }

    // The bounds shown to the customer come from the latest offer's own snapshot (the same
    // snapshot every driver answering this request already saw), not from today's admin settings.
    // With no offer yet, an open-range snapshot is the truthful default.
    const snapshot = await this.pool.query<{
      range_min_minor: number;
      range_max_minor: number;
      range_enforced: boolean;
    }>(
      `SELECT range_min_minor, range_max_minor, range_enforced
         FROM offers WHERE request_id = $1 ORDER BY created_at DESC LIMIT 1`,
      [requestId],
    );
    const snapshotRow = snapshot.rows[0];
    const bounds =
      snapshotRow === undefined
        ? proposalBounds(
            referenceMinor,
            {
              enabled: false,
              minBp: DEFAULT_PROPOSAL_MIN_BP,
              maxBp: DEFAULT_PROPOSAL_MAX_BP,
            },
            this.env.PROPOSAL_MAX_DZD,
          )
        : {
            referenceMinor,
            minMinor: Number(snapshotRow.range_min_minor),
            maxMinor: Number(snapshotRow.range_max_minor),
            minDzd: Math.ceil(Number(snapshotRow.range_min_minor) / 100),
            maxDzd: Math.floor(Number(snapshotRow.range_max_minor) / 100),
            rangeEnforced: snapshotRow.range_enforced === true,
          };

    const rows = await this.pool.query<{
      proposal_id: string;
      offer_id: string;
      price_minor: number;
      price_source: "REFERENCE" | "PROPOSAL";
      created_at: Date;
      expires_at: Date;
      eta_s: number | null;
      distance_m: number | null;
      legal_name: string;
      provider_class: string;
      rating: number | null;
    }>(
      `SELECT p.id AS proposal_id, p.offer_id, p.price_minor, p.price_source,
              p.created_at, p.expires_at, o.eta_s, o.distance_m,
              pr.legal_name, pr.provider_class,
              (SELECT round(avg(rr.stars)::numeric, 2)::float8
                 FROM request_ratings rr JOIN offers won ON won.request_id = rr.request_id
                WHERE won.provider_id = pr.id AND won.status = 'ACCEPTED') AS rating
         FROM offer_proposals p
         JOIN offers o ON o.id = p.offer_id
         JOIN providers pr ON pr.id = p.provider_id
         JOIN service_requests r ON r.id = p.request_id
        WHERE p.request_id = $1 AND p.status = 'ACTIVE' AND o.status = 'PROPOSED'
          AND p.expires_at > now() AND r.status = 'OFFERED'
        ORDER BY p.created_at DESC`,
      [requestId],
    );

    const average = await this.market.cellFor(
      request.vehicle_class,
      Number(request.distance_m ?? 0),
      request.wilaya,
    );
    const averageMeanMinor = average !== null && average.published ? average.meanTotalMinor : null;
    const highPriceWarningThresholdMinor = highPriceThresholdMinor(
      referenceMinor,
      averageMeanMinor,
      this.env.PROPOSAL_HIGH_PRICE_MULTIPLE,
    );

    return {
      requestId,
      status: request.status,
      reference: {
        totalMinor: referenceMinor,
        currency: request.price_snapshot.currency ?? "DZD",
        distanceMeters: Number(request.price_snapshot.distanceMeters ?? request.distance_m ?? 0),
        capApplied: request.price_snapshot.capApplied === true,
      },
      range: {
        minMinor: bounds.minMinor,
        maxMinor: bounds.maxMinor,
        minDzd: bounds.minDzd,
        maxDzd: bounds.maxDzd,
        enforced: bounds.rangeEnforced,
      },
      highPriceWarningMultiple: this.env.PROPOSAL_HIGH_PRICE_MULTIPLE,
      highPriceWarningThresholdMinor,
      budgetMinor: request.max_budget_minor,
      selected:
        request.agreed_price_minor === null
          ? null
          : {
              priceMinor: Number(request.agreed_price_minor),
              offerId: request.selected_offer_id,
            },
      marketAverage: average,
      proposals: orderProposalsForDisplay(
        rows.rows.map((row) => ({
          proposalId: row.proposal_id,
          offerId: row.offer_id,
          priceMinor: Number(row.price_minor),
          priceSource: row.price_source,
          highPriceWarning: isHighPriceProposal(
            Number(row.price_minor),
            referenceMinor,
            averageMeanMinor,
            this.env.PROPOSAL_HIGH_PRICE_MULTIPLE,
          ),
          etaSeconds: Number(row.eta_s ?? 0),
          distanceMeters: row.distance_m === null ? null : Number(row.distance_m),
          createdAt: row.created_at.toISOString(),
          expiresAt: row.expires_at.toISOString(),
          provider: {
            // A display name, never a phone number or exact position before selection.
            name: row.legal_name,
            providerClass: row.provider_class,
            rating: row.rating === null ? null : Number(row.rating),
          },
        })),
      ),
    };
  }

  /** Select one proposal. The response is the agreed job; the price never changes after this. */
  @Post(":id/proposals/:proposalId/select")
  @HttpCode(OK)
  @RateLimit(DECIDE_PER_MINUTE, 60)
  async select(
    @Param("id", RequestIdPipe) requestId: string,
    @Param("proposalId", RequestIdPipe) proposalId: string,
    @Headers() headers: Record<string, unknown>,
    @CurrentCaller() caller: Caller | null,
  ): Promise<unknown> {
    const user = requireCaller(caller);
    if (user.role !== "CUSTOMER") {
      throw new DomainError("forbidden", "only a CUSTOMER may select a proposal");
    }
    const key = idempotencyKeyFrom(headers);
    const selection = await this.proposals.select(
      requestId,
      user.userId,
      proposalId,
      key,
      "CUSTOMER",
    );
    if (!selection.idempotent) this.announce(selection);
    return {
      requestId: selection.requestId,
      offerId: selection.offerId,
      proposalId: selection.proposalId,
      priceMinor: selection.priceMinor,
      priceSource: selection.priceSource,
      agreedPriceMinor: selection.agreedPriceMinor,
      replayed: selection.idempotent,
      status: "ACCEPTED",
    };
  }

  /**
   * A maximum budget, in whole dinars. When a proposal at or below it exists, the best by ETA is
   * selected immediately; otherwise the budget waits for the next proposal.
   */
  @Put(":id/budget")
  @HttpCode(OK)
  @RateLimit(DECIDE_PER_MINUTE, 60)
  async budget(
    @Param("id", RequestIdPipe) requestId: string,
    @Body() body: unknown,
    @CurrentCaller() caller: Caller | null,
  ): Promise<unknown> {
    const user = requireCaller(caller);
    const input = parseBudget(body);
    const request = await this.owned(requestId, user.userId);
    if (request.agreed_price_minor !== null) {
      throw new DomainError("conflict", "this request already has an agreed price", {
        reason: "already_selected",
      });
    }
    if (!["SEARCHING", "OFFERED"].includes(request.status)) {
      throw new DomainError("conflict", "this request is not choosing a provider", {
        reason: "request_not_searching",
      });
    }
    await this.pool.query(`UPDATE service_requests SET max_budget_minor = $2 WHERE id = $1`, [
      requestId,
      input.maxBudgetDzd === null ? null : input.maxBudgetDzd * 100,
    ]);

    let selected: SelectionOutcome | null = null;
    if (input.maxBudgetDzd !== null) {
      selected = await this.proposals.autoSelect(requestId).catch((error) => {
        if (error instanceof DomainError && error.code === "conflict") return null;
        throw error;
      });
      if (selected !== null) this.announce(selected);
    }
    return {
      requestId,
      maxBudgetMinor: input.maxBudgetDzd === null ? null : input.maxBudgetDzd * 100,
      selected:
        selected === null
          ? null
          : {
              proposalId: selected.proposalId,
              offerId: selected.offerId,
              priceMinor: selected.priceMinor,
            },
    };
  }

  /**
   * Decline every proposal and wait for a fresh round, optionally widening the search radius.
   * The request returns to SEARCHING and a dispatch job is queued for the next candidates.
   */
  @Post(":id/proposals/decline-all")
  @HttpCode(OK)
  @RateLimit(DECIDE_PER_MINUTE, 60)
  async declineAll(
    @Param("id", RequestIdPipe) requestId: string,
    @Body() body: unknown,
    @CurrentCaller() caller: Caller | null,
  ): Promise<unknown> {
    const user = requireCaller(caller);
    if (user.role !== "CUSTOMER") {
      throw new DomainError("forbidden", "only a CUSTOMER may decline proposals");
    }
    const input = parseDeclineAll(body);
    const outcome = await this.proposals.declineAll(requestId, user.userId, input.widenSearch);
    await this.queue.enqueueDispatch(dispatchJobFor(requestId, 1));
    this.realtime.emitToRequest(requestId, "proposals.changed", {
      requestId,
      at: new Date().toISOString(),
    });
    this.realtime.emitToRequest(requestId, "status.changed", {
      requestId,
      to: "SEARCHING",
      at: new Date().toISOString(),
    });
    return { ...outcome, dispatchQueued: true };
  }

  /** The average alone, for the price screen before any proposal exists. */
  @Get(":id/market-average")
  @RateLimit(READ_PER_MINUTE, 60)
  async average(
    @Param("id", RequestIdPipe) requestId: string,
    @CurrentCaller() caller: Caller | null,
  ): Promise<unknown> {
    const user = requireCaller(caller);
    const request = await this.owned(requestId, user.userId);
    const average = await this.market.cellFor(
      request.vehicle_class,
      Number(request.distance_m ?? 0),
      request.wilaya,
    );
    return { requestId, available: average !== null, marketAverage: average };
  }

  /** The request, if this caller owns it. A stranger is refused, never told it exists. */
  private async owned(requestId: string, customerId: string): Promise<RequestPricing> {
    const result = await this.pool.query<RequestPricing>(
      `SELECT customer_id, status, problem_type, vehicle_class, distance_m, wilaya,
              price_snapshot, max_budget_minor, agreed_price_minor, selected_offer_id
         FROM service_requests WHERE id = $1`,
      [requestId],
    );
    const row = result.rows[0];
    if (row === undefined) throw new DomainError("not_found", "no such request");
    if (row.customer_id !== customerId) {
      throw new DomainError("forbidden", "this request belongs to another customer");
    }
    return row;
  }

  private announce(selection: SelectionOutcome): void {
    this.realtime.emitToRequest(selection.requestId, "proposals.changed", {
      requestId: selection.requestId,
      at: new Date().toISOString(),
    });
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
}

/** Decline-all body: wait for new proposals, or widen the search radius for the next round. */
function parseDeclineAll(raw: unknown): { readonly widenSearch: boolean } {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    throw new DomainError("invalid_input", "invalid decline-all body");
  }
  const record = raw as Record<string, unknown>;
  const unknownKeys = Object.keys(record).filter((key) => key !== "widenSearch");
  if (unknownKeys.length > 0) {
    throw new DomainError("invalid_input", `unknown decline-all field "${unknownKeys[0] ?? ""}"`);
  }
  const value = record["widenSearch"];
  if (typeof value !== "boolean") {
    throw new DomainError("invalid_input", "widenSearch must be true or false");
  }
  return { widenSearch: value };
}

/** A whole-dinar budget, or null to clear it. */
function parseBudget(raw: unknown): { readonly maxBudgetDzd: number | null } {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    throw new DomainError("invalid_input", "invalid budget body");
  }
  const record = raw as Record<string, unknown>;
  const unknownKeys = Object.keys(record).filter((key) => key !== "maxBudgetDzd");
  if (unknownKeys.length > 0) {
    throw new DomainError("invalid_input", `unknown budget field "${unknownKeys[0] ?? ""}"`);
  }
  const value = record["maxBudgetDzd"];
  if (value === null) return { maxBudgetDzd: null };
  if (typeof value !== "number" || !Number.isInteger(value) || value <= 0 || value > 21_474_836) {
    throw new DomainError(
      "invalid_input",
      "maxBudgetDzd must be a positive whole number of dinars",
    );
  }
  return { maxBudgetDzd: value };
}
