/**
 * Driver proposals and the customer's selection (ADR-0017).
 *
 * The safety rule is the same one acceptance had, moved one step later: EXACTLY ONE PROPOSAL BECOMES
 * THE JOB. Selection locks the REQUEST row first, then the offer and proposal rows, so two customers'
 * taps, or one customer's double tap, cannot both win. The `offers_one_accepted_per_request` unique
 * index is still the database backstop; this service is the application half.
 *
 * The reference price is read from the offer's own snapshot. A configuration change after the offer
 * was made does not move its band, and a proposal is validated against the band the provider saw.
 */

import type pg from "pg";
import {
  DEFAULT_DISPATCH_POLICY,
  PROVIDER_HELD_STATUSES,
  DomainError,
  OutOfRangeError,
  bestProposalWithinBudget,
  proposalPriceMinor,
  type Actor,
  type ProposalBounds,
  type RequestStatus,
} from "@roadhelp/shared";
import type { QueryRunner, RequestStateMachine } from "./request-state-machine.js";

export const DEFAULT_PROPOSAL_TTL_SECONDS = 60;

/** A customer can widen a stalled search, but not turn dispatch into a country-wide broadcast. */
export const MAX_WIDENED_SEARCH_RADIUS_METERS = 100_000;

export type ProposalStatus = "ACTIVE" | "WITHDRAWN" | "EXPIRED" | "SELECTED" | "CANCELLED";

export interface ProposalRecord {
  readonly proposalId: string;
  readonly offerId: string;
  readonly requestId: string;
  readonly providerId: string;
  readonly priceMinor: number;
  readonly priceSource: "REFERENCE" | "PROPOSAL";
  readonly status: ProposalStatus;
  readonly createdAt: string;
  readonly expiresAt: string;
}

export interface ProposalOutcome {
  readonly proposal: ProposalRecord;
  /** True when a repeat tap found the same active proposal instead of creating a second one. */
  readonly idempotent: boolean;
}

export interface DeclineAllOutcome {
  readonly requestId: string;
  readonly status: "SEARCHING";
  readonly declinedProposals: number;
  readonly declinedOffers: number;
  readonly widenSearch: boolean;
  readonly searchRadiusMeters: number;
}

export interface SelectionOutcome {
  readonly requestId: string;
  readonly offerId: string;
  readonly proposalId: string;
  readonly providerId: string;
  readonly priceMinor: number;
  readonly priceSource: "REFERENCE" | "PROPOSAL";
  readonly agreedPriceMinor: number;
  readonly idempotent: boolean;
}

interface OfferPricingRow {
  readonly request_id: string;
  readonly provider_id: string;
  readonly offer_status: string;
  readonly offer_expires_at: Date;
  readonly reference_price_minor: number;
  readonly range_min_minor: number;
  readonly range_max_minor: number;
  readonly range_enforced: boolean;
  readonly service_type: string;
  readonly request_status: RequestStatus;
  readonly customer_id: string;
  readonly vehicle_class: string;
  readonly problem_type: string;
}

const OFFER_PRICING_SQL = `
  SELECT o.request_id, o.provider_id, o.status AS offer_status, o.expires_at AS offer_expires_at,
         o.reference_price_minor, o.range_min_minor, o.range_max_minor, o.range_enforced, o.service_type,
         r.status AS request_status, r.customer_id, r.vehicle_class, r.problem_type
    FROM offers o JOIN service_requests r ON r.id = o.request_id
   WHERE o.id = $1
`;

const LOCK_REQUEST_SQL = `
  SELECT status, customer_id, agreed_price_minor, selected_offer_id, max_budget_minor,
         search_radius_m
    FROM service_requests WHERE id = $1 FOR UPDATE
`;

const LOCK_OFFER_SQL = `
  SELECT id, request_id, provider_id, status FROM offers WHERE id = $1 FOR UPDATE
`;

const PROVIDER_ELIGIBLE_SQL = `
  SELECT p.user_id, p.status
    FROM providers p WHERE p.id = $1 FOR SHARE
`;

const INSERT_PROPOSAL_SQL = `
  INSERT INTO offer_proposals (
    offer_id, request_id, provider_id, price_minor, price_source, status, expires_at
  ) VALUES ($1, $2, $3, $4, $5, 'ACTIVE', now() + make_interval(secs => $6))
  RETURNING id, created_at, expires_at
`;

const MARK_OFFER_PROPOSED_SQL = `
  UPDATE offers SET status = 'PROPOSED', responded_at = now()
   WHERE id = $1 AND status = 'OFFERED'
`;

const ACTIVE_PROPOSAL_SQL = `
  SELECT id, offer_id, request_id, provider_id, price_minor, price_source, status,
         created_at, expires_at
    FROM offer_proposals
   WHERE offer_id = $1 AND status = 'ACTIVE'
`;

const PROPOSAL_FOR_SELECTION_SQL = `
  SELECT p.id, p.offer_id, p.request_id, p.provider_id, p.price_minor, p.price_source,
         p.status, p.created_at, p.expires_at,
         o.status AS offer_status
    FROM offer_proposals p JOIN offers o ON o.id = p.offer_id
   WHERE p.id = $1
   FOR UPDATE OF p, o
`;

const PROVIDER_BUSY_SQL = `
  SELECT 1 FROM offers o JOIN service_requests r ON r.id = o.request_id
   WHERE o.provider_id = $1 AND o.status = 'ACCEPTED'
     AND o.id <> $2
     AND r.status = ANY($3::request_status[])
   LIMIT 1
`;

export class ProposalService {
  constructor(
    private readonly pool: pg.Pool,
    private readonly state: RequestStateMachine,
    readonly ttlSeconds: number = DEFAULT_PROPOSAL_TTL_SECONDS,
    private readonly searchBaseRadiusMeters: number = DEFAULT_DISPATCH_POLICY.searchRadiusMeters,
  ) {
    if (!Number.isInteger(ttlSeconds) || ttlSeconds <= 0) {
      throw new OutOfRangeError(
        `proposal TTL must be a positive integer, received ${String(ttlSeconds)}`,
      );
    }
  }

  /**
   * Submit a proposal. `priceDzd` is a whole number of dinars, or null for ACCEPT_REFERENCE.
   *
   * A repeat with the same price is idempotent; a different price while the first is still ACTIVE is
   * a conflict, because "one active proposal per offer" is the rule the customer's list depends on.
   */
  async submit(
    offerId: string,
    providerId: string,
    priceDzd: number | null,
    actor: Actor,
  ): Promise<ProposalOutcome> {
    if (actor !== "PROVIDER") {
      throw new Error(`only a PROVIDER may propose, received actor "${actor}"`);
    }

    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");

      const offer = await this.loadOffer(client, offerId);
      const requestId = offer.request_id;

      // Lock order (same as acceptance): request first, then the offer row.
      const request = await this.lockRequest(client, requestId);
      const lockedOffer = await client.query<{ status: string }>(LOCK_OFFER_SQL, [offerId]);
      const offerStatus = lockedOffer.rows[0]?.status;
      if (offerStatus === undefined || offerStatus !== "OFFERED") {
        await client.query("ROLLBACK");
        throw new DomainError(
          "offer_already_taken",
          "This offer is no longer open: it was answered, withdrawn or expired.",
          { reason: "offer_not_open" },
        );
      }
      if (request === null || request.status !== "OFFERED") {
        await client.query("ROLLBACK");
        throw new DomainError(
          "offer_already_taken",
          "This job is no longer waiting for proposals.",
          { reason: "request_not_offered" },
        );
      }
      if (
        lockedOffer.rows[0] !== undefined &&
        Number(offer.offer_expires_at.getTime()) <= Date.now()
      ) {
        await client.query("ROLLBACK");
        throw new DomainError("offer_already_taken", "This offer expired.", {
          reason: "offer_not_open",
        });
      }
      if (offer.provider_id !== providerId) {
        await client.query("ROLLBACK");
        throw new DomainError("forbidden", "this offer belongs to another provider");
      }
      const provider = await client.query<{ user_id: string; status: string }>(
        PROVIDER_ELIGIBLE_SQL,
        [providerId],
      );
      const providerRow = provider.rows[0];
      if (providerRow === undefined || providerRow.status !== "VERIFIED") {
        await client.query("ROLLBACK");
        throw new DomainError("forbidden", "this provider is not eligible to propose");
      }

      // The offer's OWN snapshot: an administrator enabling or disabling the optional band later
      // cannot change what a driver already sees, and the technical ceiling was captured here too.
      const minMinorStored = Number(offer.range_min_minor);
      const maxMinorStored = Number(offer.range_max_minor);
      const bounds: ProposalBounds = {
        referenceMinor: Number(offer.reference_price_minor),
        minMinor: minMinorStored,
        maxMinor: maxMinorStored,
        minDzd: Math.ceil(minMinorStored / 100),
        maxDzd: Math.floor(maxMinorStored / 100),
        rangeEnforced: offer.range_enforced === true,
      };
      const priceMinor =
        priceDzd === null ? bounds.referenceMinor : proposalPriceMinor(priceDzd, bounds);
      const source = priceDzd === null ? "REFERENCE" : "PROPOSAL";

      const inserted = await client.query<{ id: string; created_at: Date; expires_at: Date }>(
        INSERT_PROPOSAL_SQL,
        [offerId, requestId, providerId, priceMinor, source, this.ttlSeconds],
      );
      const row = inserted.rows[0];
      if (row === undefined) throw new Error("the proposal insert reported no row");

      await client.query(MARK_OFFER_PROPOSED_SQL, [offerId]);

      await this.audit(client, {
        actorId: providerRow.user_id,
        actorRole: "PROVIDER",
        action: source === "REFERENCE" ? "offer.reference_accepted" : "offer.proposed",
        requestId,
        payload: { offerId, providerId, priceMinor, priceSource: source },
      });

      await client.query("COMMIT");

      return {
        proposal: {
          proposalId: row.id,
          offerId,
          requestId,
          providerId,
          priceMinor,
          priceSource: source,
          status: "ACTIVE",
          createdAt: row.created_at.toISOString(),
          expiresAt: row.expires_at.toISOString(),
        },
        idempotent: false,
      };
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      if (isUniqueViolation(error)) {
        // The offer already carries an ACTIVE proposal: a double tap with the same price is the
        // success the provider expects; a different price is refused rather than silently replaced.
        const existing = await this.activeProposal(offerId);
        if (
          existing !== null &&
          existing.priceSource === (priceDzd === null ? "REFERENCE" : "PROPOSAL")
        ) {
          const expected = priceDzd === null ? existing.priceMinor : priceDzd * 100;
          if (existing.priceMinor === expected) return { proposal: existing, idempotent: true };
        }
        throw new DomainError(
          "conflict",
          "this offer already has an active proposal; withdraw it before proposing another price",
          { reason: "proposal_exists" },
        );
      }
      throw error;
    } finally {
      client.release();
    }
  }

  /** Withdraw the provider's active proposal. The offer closes and the provider is free again. */
  async withdraw(offerId: string, providerId: string): Promise<void> {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      const offer = await this.loadOffer(client, offerId);
      await this.lockRequest(client, offer.request_id);
      const lockedOffer = await client.query<{ status: string }>(LOCK_OFFER_SQL, [offerId]);
      const status = lockedOffer.rows[0]?.status;
      if (status === "WITHDRAWN") {
        await client.query("COMMIT");
        return;
      }
      if (status !== "PROPOSED") {
        throw new DomainError("offer_already_taken", "This offer has no active proposal.", {
          reason: "offer_not_open",
        });
      }
      if (offer.provider_id !== providerId) {
        throw new DomainError("forbidden", "this offer belongs to another provider");
      }

      const withdrawn = await client.query(
        `UPDATE offer_proposals SET status = 'WITHDRAWN', withdrawn_at = now()
          WHERE offer_id = $1 AND status = 'ACTIVE'`,
        [offerId],
      );
      if ((withdrawn.rowCount ?? 0) === 0) {
        throw new DomainError("offer_already_taken", "This proposal was already withdrawn.", {
          reason: "offer_not_open",
        });
      }
      await client.query(
        `UPDATE offers SET status = 'WITHDRAWN', responded_at = now() WHERE id = $1`,
        [offerId],
      );
      const provider = await client.query<{ user_id: string }>(PROVIDER_ELIGIBLE_SQL, [providerId]);
      await this.audit(client, {
        actorId: provider.rows[0]?.user_id ?? null,
        actorRole: "PROVIDER",
        action: "offer.proposal_withdrawn",
        requestId: offer.request_id,
        payload: { offerId, providerId },
      });
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }

  /**
   * Decline every live proposal and return the request to SEARCHING.
   *
   * The customer can then wait for a fresh round (same radius) or widen the search (double the
   * radius, capped, with fresh dispatch attempts). Append-only: proposals are CANCELLED, offers
   * are CANCELLED, nothing is deleted. Uses the same request row lock as selection so a selection
   * racing this call cannot both win.
   */
  async declineAll(
    requestId: string,
    customerId: string,
    widenSearch: boolean,
  ): Promise<DeclineAllOutcome> {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      const request = await this.lockRequest(client, requestId);
      if (request === null) {
        await client.query("ROLLBACK");
        throw new DomainError("not_found", "no such request");
      }
      if (request.customer_id !== customerId) {
        await client.query("ROLLBACK");
        throw new DomainError("forbidden", "this request belongs to another customer");
      }
      if (request.agreed_price_minor !== null) {
        await client.query("ROLLBACK");
        throw new DomainError("conflict", "a proposal was already selected for this request", {
          reason: "already_selected",
        });
      }
      if (request.status !== "OFFERED" && request.status !== "SEARCHING") {
        await client.query("ROLLBACK");
        throw new DomainError("conflict", "this request is not choosing a provider", {
          reason: "request_not_offered",
        });
      }

      const cancelledProposals = await client.query(
        `UPDATE offer_proposals SET status = 'CANCELLED', withdrawn_at = now()
          WHERE request_id = $1 AND status = 'ACTIVE'`,
        [requestId],
      );
      const cancelledOffers = await client.query(
        `UPDATE offers SET status = 'CANCELLED', responded_at = now()
          WHERE request_id = $1 AND status IN ('OFFERED', 'PROPOSED')`,
        [requestId],
      );

      const currentRadius = Math.max(
        request.search_radius_m ?? this.searchBaseRadiusMeters,
        this.searchBaseRadiusMeters,
      );
      const nextRadius = widenSearch
        ? Math.min(MAX_WIDENED_SEARCH_RADIUS_METERS, currentRadius * 2)
        : (request.search_radius_m ?? this.searchBaseRadiusMeters);

      if (widenSearch) {
        await client.query(
          `UPDATE service_requests SET search_radius_m = $2, dispatch_attempts = 0 WHERE id = $1`,
          [requestId, nextRadius],
        );
      } else if (request.status === "OFFERED") {
        // Waiting is a fresh round of the same search; reset only if the previous attempts exhausted
        // the default budget, so a customer who declines all is not stranded by their own choice.
        await client.query(
          `UPDATE service_requests
              SET dispatch_attempts = CASE WHEN dispatch_attempts >= $2 THEN 0 ELSE dispatch_attempts END
            WHERE id = $1`,
          [requestId, DEFAULT_DISPATCH_POLICY.maxRounds],
        );
      }

      if (request.status === "OFFERED") {
        const moved = await this.state.transition(
          requestId,
          "SEARCHING",
          { id: customerId, role: "CUSTOMER" },
          {
            from: "OFFERED",
            reason: widenSearch
              ? "customer declined all proposals and widened the search"
              : "customer declined all proposals and is waiting for more",
          },
          client,
        );
        if (!moved.changed) {
          throw new Error(
            `request ${requestId} refused SEARCHING after decline-all lock; this is a state-machine bug`,
          );
        }
      }

      await this.audit(client, {
        actorId: customerId,
        actorRole: "CUSTOMER",
        action: "request.proposals_declined_all",
        requestId,
        payload: {
          declinedProposals: cancelledProposals.rowCount ?? 0,
          declinedOffers: cancelledOffers.rowCount ?? 0,
          widenSearch,
          searchRadiusMeters: nextRadius,
        },
      });

      await client.query("COMMIT");
      return {
        requestId,
        status: "SEARCHING",
        declinedProposals: cancelledProposals.rowCount ?? 0,
        declinedOffers: cancelledOffers.rowCount ?? 0,
        widenSearch,
        searchRadiusMeters: nextRadius,
      };
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }

  /**
   * Select a proposal as the customer. Exactly one selection wins; a repeat of the same one is
   * idempotent, and a different one after a selection is a conflict.
   */
  async select(
    requestId: string,
    customerId: string,
    proposalId: string,
    selectionKey: string,
    actor: Actor,
  ): Promise<SelectionOutcome> {
    if (actor !== "CUSTOMER") {
      throw new Error(`only a CUSTOMER may select a proposal, received actor "${actor}"`);
    }
    if (selectionKey.trim().length === 0) {
      throw new OutOfRangeError("a selection idempotency key is required");
    }

    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      const request = await this.lockRequest(client, requestId);
      if (request === null) {
        await client.query("ROLLBACK");
        throw new DomainError("not_found", "no such request");
      }
      if (request.customer_id !== customerId) {
        await client.query("ROLLBACK");
        throw new DomainError("forbidden", "this request belongs to another customer");
      }

      const proposal = await client.query<{
        id: string;
        offer_id: string;
        request_id: string;
        provider_id: string;
        price_minor: number;
        price_source: "REFERENCE" | "PROPOSAL";
        status: string;
        offer_status: string;
        expires_at: Date;
      }>(PROPOSAL_FOR_SELECTION_SQL, [proposalId]);
      const chosen = proposal.rows[0];
      if (chosen === undefined || chosen.request_id !== requestId) {
        await client.query("ROLLBACK");
        throw new DomainError("not_found", "no such proposal for this request");
      }

      // A repeat selection answers with the SAME job, never "another customer took it".
      if (request.agreed_price_minor !== null) {
        if (request.selected_offer_id === chosen.offer_id) {
          const selected = await this.selectionOf(client, requestId);
          await client.query("COMMIT");
          return { ...selected, idempotent: true };
        }
        await client.query("ROLLBACK");
        throw new DomainError("conflict", "a proposal was already selected for this request", {
          reason: "already_selected",
        });
      }

      if (request.status !== "OFFERED") {
        await client.query("ROLLBACK");
        throw new DomainError("conflict", "this request is no longer choosing a provider", {
          reason: "request_not_offered",
        });
      }
      if (chosen.status !== "ACTIVE" || chosen.offer_status !== "PROPOSED") {
        await client.query("ROLLBACK");
        throw new DomainError("offer_already_taken", "this proposal is no longer active", {
          reason: "proposal_not_active",
        });
      }
      if (chosen.expires_at.getTime() <= Date.now()) {
        await client.query("ROLLBACK");
        throw new DomainError("offer_already_taken", "this proposal expired", {
          reason: "proposal_expired",
        });
      }

      const provider = await client.query<{ user_id: string; status: string }>(
        `SELECT user_id, status FROM providers WHERE id = $1 FOR SHARE`,
        [chosen.provider_id],
      );
      if (provider.rows[0]?.status !== "VERIFIED") {
        await client.query("ROLLBACK");
        throw new DomainError("conflict", "this provider is no longer eligible", {
          reason: "provider_not_eligible",
        });
      }
      const busy = await client.query(PROVIDER_BUSY_SQL, [
        chosen.provider_id,
        chosen.offer_id,
        [...PROVIDER_HELD_STATUSES],
      ]);
      if ((busy.rowCount ?? 0) > 0) {
        await client.query("ROLLBACK");
        throw new DomainError("conflict", "this provider already holds another job", {
          reason: "provider_busy",
        });
      }

      await client.query(
        `UPDATE offer_proposals SET status = 'SELECTED', selected_at = now() WHERE id = $1`,
        [proposalId],
      );
      await client.query(
        `UPDATE offers SET status = 'ACCEPTED', selected_price_minor = $2, price_source = $3,
                           selected_at = now(), responded_at = COALESCE(responded_at, now())
          WHERE id = $1`,
        [chosen.offer_id, chosen.price_minor, chosen.price_source],
      );
      await client.query(
        `UPDATE offers SET status = 'CANCELLED', responded_at = now()
          WHERE request_id = $1 AND id <> $2 AND status IN ('OFFERED', 'PROPOSED')`,
        [requestId, chosen.offer_id],
      );
      await client.query(
        `UPDATE offer_proposals SET status = 'CANCELLED'
          WHERE request_id = $1 AND offer_id <> $2 AND status = 'ACTIVE'`,
        [requestId, chosen.offer_id],
      );
      await client.query(
        `UPDATE service_requests
            SET agreed_price_minor = $2, agreed_price_source = $3,
                selected_offer_id = $4, selected_at = now(), selection_key = $5
          WHERE id = $1`,
        [requestId, chosen.price_minor, chosen.price_source, chosen.offer_id, selectionKey],
      );

      const moved = await this.state.transition(
        requestId,
        "ACCEPTED",
        { id: customerId, role: "CUSTOMER" },
        { from: "OFFERED", reason: "customer selected a driver proposal" },
        client,
      );
      if (!moved.changed) {
        throw new Error(
          `request ${requestId} refused ACCEPTED after the selection lock; this is a state-machine bug`,
        );
      }

      await this.audit(client, {
        actorId: customerId,
        actorRole: "CUSTOMER",
        action: "request.proposal_selected",
        requestId,
        payload: {
          offerId: chosen.offer_id,
          proposalId,
          providerId: chosen.provider_id,
          priceMinor: chosen.price_minor,
          priceSource: chosen.price_source,
        },
      });

      await client.query("COMMIT");
      return {
        requestId,
        offerId: chosen.offer_id,
        proposalId,
        providerId: chosen.provider_id,
        priceMinor: chosen.price_minor,
        priceSource: chosen.price_source,
        agreedPriceMinor: chosen.price_minor,
        idempotent: false,
      };
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }

  /**
   * Auto-select the best proposal under the customer's budget, if one exists.
   *
   * The same `select` runs, so the request lock, the state transition and the audit are shared; the
   * only difference is the actor and the key. A budget tap is a customer instruction, so the history
   * names the customer.
   */
  async autoSelect(requestId: string): Promise<SelectionOutcome | null> {
    const request = await this.pool.query<{
      customer_id: string;
      status: RequestStatus;
      max_budget_minor: number | null;
      agreed_price_minor: number | null;
    }>(
      `SELECT customer_id, status, max_budget_minor, agreed_price_minor
         FROM service_requests WHERE id = $1`,
      [requestId],
    );
    const row = request.rows[0];
    if (row === undefined || row.agreed_price_minor !== null) return null;
    if (row.status !== "OFFERED" || row.max_budget_minor === null) return null;

    const proposals = await this.pool.query<{
      proposal_id: string;
      price_minor: number;
      eta_seconds: number | null;
      created_at: Date;
    }>(
      `SELECT p.id AS proposal_id, p.price_minor, o.eta_s AS eta_seconds, p.created_at
         FROM offer_proposals p JOIN offers o ON o.id = p.offer_id
        WHERE p.request_id = $1 AND p.status = 'ACTIVE' AND p.expires_at > now()
          AND o.status = 'PROPOSED'`,
      [requestId],
    );
    const best = bestProposalWithinBudget(
      proposals.rows.map((proposal) => ({
        proposalId: proposal.proposal_id,
        priceMinor: Number(proposal.price_minor),
        etaSeconds: Number(proposal.eta_seconds ?? 0),
        createdAt: proposal.created_at.toISOString(),
      })),
      Number(row.max_budget_minor),
    );
    if (best === null) return null;
    return this.select(
      requestId,
      row.customer_id,
      best.proposalId,
      `auto:${requestId}`,
      "CUSTOMER",
    );
  }

  /** Expire proposals past their TTL; the offers that carried them close with them. */
  async expireOverdueProposals(requestId?: string): Promise<number> {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      const expired = await client.query<{ offer_id: string }>(
        `UPDATE offer_proposals SET status = 'EXPIRED', withdrawn_at = now()
          WHERE status = 'ACTIVE' AND expires_at < now()
            AND ($1::uuid IS NULL OR request_id = $1)
          RETURNING offer_id`,
        [requestId ?? null],
      );
      if (expired.rows.length > 0) {
        await client.query(
          `UPDATE offers SET status = 'EXPIRED', responded_at = now()
            WHERE id = ANY($1::uuid[]) AND status = 'PROPOSED'`,
          [expired.rows.map((row) => row.offer_id)],
        );
      }
      await client.query("COMMIT");
      return expired.rows.length;
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }

  /** The ACTIVE proposal of one offer, or null. Used by the idempotent double-tap path. */
  async activeProposal(offerId: string): Promise<ProposalRecord | null> {
    const result = await this.pool.query<{
      id: string;
      offer_id: string;
      request_id: string;
      provider_id: string;
      price_minor: number;
      price_source: "REFERENCE" | "PROPOSAL";
      status: ProposalStatus;
      created_at: Date;
      expires_at: Date;
    }>(ACTIVE_PROPOSAL_SQL, [offerId]);
    const row = result.rows[0];
    if (row === undefined) return null;
    return {
      proposalId: row.id,
      offerId: row.offer_id,
      requestId: row.request_id,
      providerId: row.provider_id,
      priceMinor: Number(row.price_minor),
      priceSource: row.price_source,
      status: row.status,
      createdAt: row.created_at.toISOString(),
      expiresAt: row.expires_at.toISOString(),
    };
  }

  private async loadOffer(client: QueryRunner, offerId: string): Promise<OfferPricingRow> {
    const result = await client.query<OfferPricingRow>(OFFER_PRICING_SQL, [offerId]);
    const row = result.rows[0];
    if (row === undefined) {
      throw new DomainError("not_found", "no such offer");
    }
    return row;
  }

  private async lockRequest(
    client: QueryRunner,
    requestId: string,
  ): Promise<{
    status: RequestStatus;
    customer_id: string;
    agreed_price_minor: number | null;
    selected_offer_id: string | null;
    max_budget_minor: number | null;
    search_radius_m: number | null;
  } | null> {
    const result = await client.query<{
      status: RequestStatus;
      customer_id: string;
      agreed_price_minor: number | null;
      selected_offer_id: string | null;
      max_budget_minor: number | null;
      search_radius_m: number | null;
    }>(LOCK_REQUEST_SQL, [requestId]);
    return result.rows[0] ?? null;
  }

  private async selectionOf(
    client: QueryRunner,
    requestId: string,
  ): Promise<Omit<SelectionOutcome, "idempotent">> {
    const result = await client.query<{
      id: string;
      selected_offer_id: string;
      agreed_price_minor: number;
      agreed_price_source: "REFERENCE" | "PROPOSAL";
      offer_id: string;
      proposal_id: string;
      provider_id: string;
    }>(
      `SELECT r.id, r.selected_offer_id, r.agreed_price_minor, r.agreed_price_source,
              o.id AS offer_id, p.id AS proposal_id, p.provider_id
         FROM service_requests r
         JOIN offers o ON o.id = r.selected_offer_id
         JOIN offer_proposals p ON p.offer_id = o.id
        WHERE r.id = $1`,
      [requestId],
    );
    const row = result.rows[0];
    if (row === undefined) {
      throw new Error(`request ${requestId} is selected but its proposal cannot be read`);
    }
    return {
      requestId: row.id,
      offerId: row.offer_id,
      proposalId: row.proposal_id,
      providerId: row.provider_id,
      priceMinor: Number(row.agreed_price_minor),
      priceSource: row.agreed_price_source,
      agreedPriceMinor: Number(row.agreed_price_minor),
    };
  }

  private async audit(
    client: QueryRunner,
    entry: {
      actorId: string | null;
      actorRole: "PROVIDER" | "CUSTOMER";
      action: string;
      requestId: string;
      payload: Readonly<Record<string, unknown>>;
    },
  ): Promise<void> {
    await client.query(
      `INSERT INTO audit_log (actor_id, actor_role, action, entity_type, entity_id, after)
       VALUES ($1, $2, $3, 'service_request', $4, $5::jsonb)`,
      [
        entry.actorId,
        entry.actorRole,
        entry.action,
        entry.requestId,
        JSON.stringify(entry.payload),
      ],
    );
  }
}

function isUniqueViolation(error: unknown): boolean {
  return (
    typeof error === "object" && error !== null && (error as { code?: unknown }).code === "23505"
  );
}
