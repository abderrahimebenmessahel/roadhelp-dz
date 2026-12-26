/**
 * The trust-and-safety admin surface (docs/API-DESIGN.md §7, ROADMAP Phase 5).
 *
 * WHY THIS IS A SEPARATE MODULE: the admin dashboard is a different caller with a different job, and
 * its reads are cross-provider by design. It is NOT part of the public API contract (`openapi.yaml`
 * deliberately omits /v1/admin/*, docs/SECURITY.md §3): a client generated from the published
 * contract cannot reach these routes, and every one of them is authorized here, not by the UI.
 *
 * THE RBAC MATRIX, enforced in this file (docs/SECURITY.md §3):
 *
 *   | action                                             | ADMIN | MODERATOR |
 *   | -------------------------------------------------- | ----- | --------- |
 *   | read queue / live / metrics / audit / tariffs / disputes | yes | yes  |
 *   | review documents, moderate directory                | yes   | yes       |
 *   | verify / suspend / ban a provider                   | yes   | no        |
 *   | create a tariff version                             | yes   | no        |
 *   | open or resolve a dispute                           | yes   | yes       |
 *
 * The database is the last line for the status rules: `providers.status` is an enum, the request
 * transitions are enforced by migration 007's trigger, and the price cap by the tariff CHECKs. This
 * service adds the business rules the schema cannot express — an audit row with every decision, and
 * "a suspension cancels the offers the provider can no longer answer".
 */

import { Inject, Injectable } from "@nestjs/common";
import pg from "pg";
import {
  DomainError,
  maskPhoneNumber,
  type ProviderStatus,
  type RequestStatus,
  type UserRole,
} from "@roadhelp/shared";
import { RequestStateMachine } from "@roadhelp/dispatch";
import { PG_POOL } from "../app.tokens.js";
import { REQUEST_STATE_MACHINE } from "../dispatch/tokens.js";
import { RealtimeGateway } from "../realtime/realtime.gateway.js";
import { AuditAction, AuditLogService } from "../audit/audit-log.service.js";
import type { Caller } from "../audit/audit-log.service.js";
import type { MarketStatsService } from "../market/market.service.js";
import { MARKET_STATS } from "../market/tokens.js";
import type {
  AdminProviderStatus,
  AuditQuery,
  DisputeAction,
  ProposalRangeUpdate,
  ProviderStatusUpdate,
  QueueQuery,
  TariffDraft,
} from "./admin.schemas.js";

/** Roles that may perform EVERY admin action. */
const FULL_ADMIN: readonly UserRole[] = ["ADMIN", "SUPER_ADMIN"];
/** Roles that may read the dashboards, review documents, moderate and resolve disputes. */
const STAFF: readonly UserRole[] = ["ADMIN", "SUPER_ADMIN", "MODERATOR"];

/** The legal provider status moves. A ban is terminal; a suspension is an appealable pause. */
const STATUS_MOVES: Readonly<Record<ProviderStatus, readonly AdminProviderStatus[]>> = {
  PENDING: ["VERIFIED", "SUSPENDED", "BANNED"],
  VERIFIED: ["SUSPENDED", "BANNED"],
  SUSPENDED: ["VERIFIED", "BANNED"],
  BANNED: [],
};

/** The queue row, as the SQL returns it. */
interface QueueRow {
  provider_id: string;
  legal_name: string;
  phone_e164: string;
  provider_class: string;
  status: string;
  is_online: boolean;
  created_at: Date;
  pending_documents: number;
  approved_documents: number;
  rejected_documents: number;
}

interface TariffRow {
  id: string;
  tariff_key: string;
  name: string;
  version: number;
  currency: string;
  base_fare_minor: string;
  per_km_minor: string;
  min_fare_minor: string;
  max_fare_minor: string;
  cancel_fee_minor: string;
  grace_window_seconds: number;
  night_surcharge_bp: number;
  remote_surcharge_bp: number;
  remote_threshold_km: number;
  night_window_start_hour: number;
  night_window_end_hour: number;
  effective_from: Date;
  effective_to: Date | null;
  created_at: Date;
}

export interface QueueItemView {
  readonly providerId: string;
  readonly legalName: string;
  readonly phoneMasked: string;
  readonly providerClass: string;
  readonly status: string;
  readonly isOnline: boolean;
  readonly createdAt: Date;
  readonly documents: {
    readonly pending: number;
    readonly approved: number;
    readonly rejected: number;
  };
}

export interface TariffView {
  readonly id: string;
  readonly tariffKey: string;
  readonly name: string;
  readonly version: number;
  readonly currency: string;
  readonly baseFareMinor: number;
  readonly perKmMinor: number;
  readonly minFareMinor: number;
  readonly maxFareMinor: number;
  readonly cancelFeeMinor: number;
  readonly graceWindowSeconds: number;
  readonly nightSurchargeBp: number;
  readonly remoteSurchargeBp: number;
  readonly remoteThresholdKm: number;
  readonly nightWindowStartHour: number;
  readonly nightWindowEndHour: number;
  readonly effectiveFrom: Date;
  readonly effectiveTo: Date | null;
}

@Injectable()
export class AdminService {
  constructor(
    @Inject(PG_POOL) private readonly pool: pg.Pool,
    @Inject(AuditLogService) private readonly audit: AuditLogService,
    @Inject(REQUEST_STATE_MACHINE) private readonly state: RequestStateMachine,
    @Inject(RealtimeGateway) private readonly realtime: RealtimeGateway,
    @Inject(MARKET_STATS) private readonly market: MarketStatsService,
  ) {}

  // ── the provider verification queue and decisions ─────────────────────────────────────────────

  /** The verification queue: pending providers by default, oldest first, with their document counts. */
  async queue(caller: Caller, query: QueueQuery): Promise<{ items: readonly QueueItemView[] }> {
    this.assertStaff(caller);
    const status = query.status ?? "PENDING";
    const result = await this.pool.query<QueueRow>(
      `SELECT p.id AS provider_id, p.legal_name, u.phone_e164,
              p.provider_class::text AS provider_class, p.status::text AS status,
              p.is_online, p.created_at,
              count(latest.id) FILTER (WHERE latest.status = 'PENDING')::int  AS pending_documents,
              count(latest.id) FILTER (WHERE latest.status = 'APPROVED')::int AS approved_documents,
              count(latest.id) FILTER (WHERE latest.status = 'REJECTED')::int AS rejected_documents
         FROM providers p
         JOIN users u ON u.id = p.user_id
         -- Only the LATEST submission per requirement: a re-submitted document must not also count
         -- the earlier approval it replaced (the detail screen already shows the latest).
         LEFT JOIN (
           SELECT DISTINCT ON (d.provider_id, d.requirement_id)
                  d.id, d.provider_id, d.status
             FROM provider_documents d
            ORDER BY d.provider_id, d.requirement_id, d.created_at DESC, d.id DESC
         ) latest ON latest.provider_id = p.id
        WHERE p.status::text = $1
        GROUP BY p.id, u.phone_e164
        ORDER BY p.created_at ASC, p.id ASC
        LIMIT $2 OFFSET $3`,
      [status, query.limit, query.offset],
    );
    return {
      items: result.rows.map((row) => ({
        providerId: row.provider_id,
        legalName: row.legal_name,
        // Masked: an operator deciding a verification needs to identify the account, not to phone it
        // from a dashboard that may be left open (docs/SECURITY.md §3-I).
        phoneMasked: maskPhoneNumber(row.phone_e164),
        providerClass: row.provider_class,
        status: row.status,
        isOnline: row.is_online,
        createdAt: row.created_at,
        documents: {
          pending: row.pending_documents,
          approved: row.approved_documents,
          rejected: row.rejected_documents,
        },
      })),
    };
  }

  /**
   * Verify, suspend or ban a provider.
   *
   * THREE RULES, in order:
   *  1. an illegal move (e.g. BANNED -> VERIFIED) is a 409, not a silent no-op;
   *  2. VERIFIED requires every REQUIRED, active document requirement to be SATISFIED — approving an
   *     account whose documents are missing is the exact thing the queue exists to prevent;
   *  3. SUSPENDED/BANNED cancels every open offer and takes the provider offline, in the SAME
   *     transaction as the status change and its audit row. A provider who cannot be dispatched must
   *     not keep a customer waiting on an offer they can still see.
   *
   * A held job is deliberately NOT cancelled: the customer is mid-service with that provider, and a
   * suspension is not a reason to leave a car on the hard shoulder. New dispatch already excludes the
   * provider because the candidate query requires status = 'VERIFIED'.
   */
  async setProviderStatus(
    caller: Caller,
    providerId: string,
    input: ProviderStatusUpdate,
  ): Promise<{ providerId: string; status: ProviderStatus; offersCancelled: number }> {
    this.assertAdmin(caller);
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      const currentResult = await client.query<{
        status: ProviderStatus;
        provider_class: string;
        user_id: string;
      }>(
        `SELECT status, provider_class::text AS provider_class, user_id
           FROM providers WHERE id = $1 FOR UPDATE`,
        [providerId],
      );
      const current = currentResult.rows[0];
      if (current === undefined) {
        throw new DomainError("not_found", `no provider with id ${providerId}`);
      }
      if (current.status === input.status) {
        throw new DomainError("conflict", `provider is already ${input.status}`);
      }
      if (!STATUS_MOVES[current.status].includes(input.status)) {
        throw new DomainError(
          "conflict",
          `provider cannot move from ${current.status} to ${input.status}`,
        );
      }

      if (input.status === "VERIFIED") {
        const missing = await client.query<{ missing: number }>(
          `SELECT count(*)::int AS missing
             FROM document_requirements r
            WHERE r.is_active AND r.is_required
              AND (r.applies_to_provider_class IS NULL OR r.applies_to_provider_class::text = $2)
              AND NOT EXISTS (
                -- The LATEST document per requirement must be approved. A provider who was approved
                -- and then submitted a replacement that is pending or rejected is NOT verified; the
                -- old query only asked whether SOME approved row existed, which let a re-submitted
                -- (unreviewed) document ride on an earlier approval (Phase 5 review, blocker).
                SELECT 1
                  FROM (
                    SELECT DISTINCT ON (d.requirement_id)
                           d.requirement_id, d.status, d.expires_at
                      FROM provider_documents d
                     WHERE d.provider_id = $1
                     ORDER BY d.requirement_id, d.created_at DESC, d.id DESC
                  ) latest
                 WHERE latest.requirement_id = r.id
                   AND latest.status = 'APPROVED'
                   AND NOT (r.requires_expiry AND latest.expires_at IS NULL)
                   AND (latest.expires_at IS NULL OR latest.expires_at > now())
              )`,
          [providerId, current.provider_class],
        );
        const missingCount = missing.rows[0]?.missing ?? 0;
        if (missingCount > 0) {
          throw new DomainError(
            "conflict",
            `provider cannot be verified: ${String(missingCount)} required document(s) are not satisfied`,
            { missingRequiredDocuments: missingCount },
          );
        }
      }

      let offersCancelled = 0;
      let cancelledRequestIds: string[] = [];
      if (input.status === "SUSPENDED" || input.status === "BANNED") {
        const cancelled = await client.query<{ request_id: string }>(
          `UPDATE offers SET status = 'DECLINED', responded_at = now()
            WHERE provider_id = $1 AND status = 'OFFERED'
            RETURNING request_id`,
          [providerId],
        );
        offersCancelled = cancelled.rowCount ?? 0;
        cancelledRequestIds = cancelled.rows.map((row) => row.request_id);
      }

      await client.query(
        `UPDATE providers SET status = $2::provider_status, is_online = false, updated_at = now()
          WHERE id = $1`,
        [providerId, input.status],
      );

      await this.audit.recordUsing(client, {
        action: AuditAction.providerStatusChanged,
        entityType: "provider",
        entityId: providerId,
        actorId: caller.userId,
        actorRole: caller.role,
        before: { status: current.status },
        after: { status: input.status, reason: input.reason ?? null, offersCancelled },
        ip: caller.ip ?? null,
        userAgent: caller.userAgent ?? null,
      });

      await client.query("COMMIT");

      // The status change committed; a provider who was watching a request room loses that right
      // with the offer it was granted for. Without this, a suspended account keeps receiving the
      // replacement provider's live position (Phase 5 security audit, HIGH).
      for (const requestId of cancelledRequestIds) {
        this.realtime.evictUserFromRoom(current.user_id, requestId);
      }

      return { providerId, status: input.status, offersCancelled };
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }

  // ── reads the dashboards need ─────────────────────────────────────────────────────────────────

  /** The audit trail, newest first. Append-only in the database, read-only here. */
  async auditTrail(
    caller: Caller,
    query: AuditQuery,
  ): Promise<{
    items: readonly {
      id: string;
      actorId: string | null;
      actorRole: string | null;
      action: string;
      entityType: string;
      entityId: string;
      before: unknown;
      after: unknown;
      createdAt: Date;
    }[];
    nextOffset: number | null;
  }> {
    this.assertStaff(caller);
    const result = await this.pool.query<{
      id: string;
      actor_id: string | null;
      actor_role: string | null;
      action: string;
      entity_type: string;
      entity_id: string;
      before: unknown;
      after: unknown;
      created_at: Date;
    }>(
      `SELECT id, actor_id, actor_role::text AS actor_role, action, entity_type, entity_id,
              before, after, created_at
         FROM audit_log
        WHERE ($1::text IS NULL OR entity_type = $1)
          AND ($2::text IS NULL OR entity_id = $2)
          AND ($3::text IS NULL OR action = $3)
        ORDER BY created_at DESC, id DESC
        LIMIT $4 OFFSET $5`,
      [
        query.entityType ?? null,
        query.entityId ?? null,
        query.action ?? null,
        query.limit + 1,
        query.offset,
      ],
    );
    const page = result.rows.slice(0, query.limit);
    return {
      items: page.map((row) => ({
        id: row.id,
        actorId: row.actor_id,
        actorRole: row.actor_role,
        action: row.action,
        entityType: row.entity_type,
        entityId: row.entity_id,
        before: row.before,
        after: row.after,
        createdAt: row.created_at,
      })),
      nextOffset: result.rows.length > query.limit ? query.offset + query.limit : null,
    };
  }

  /** Counts an operator watches: the board, not a time series (metrics history is Prometheus'). */
  async metrics(caller: Caller): Promise<{
    requests: Readonly<Record<string, number>>;
    providers: Readonly<Record<string, number>>;
    onlineProviders: number;
    openOffers: number;
    openDisputes: number;
    reportedRatings: number;
    today: { requestsCreated: number; completed: number };
  }> {
    this.assertStaff(caller);
    const [requests, providers, online, offers, disputes, ratings, today] = await Promise.all([
      this.pool.query<{ status: string; count: number }>(
        `SELECT status::text AS status, count(*)::int AS count FROM service_requests GROUP BY status`,
      ),
      this.pool.query<{ status: string; count: number }>(
        `SELECT status::text AS status, count(*)::int AS count FROM providers GROUP BY status`,
      ),
      this.pool.query<{ count: number }>(
        `SELECT count(*)::int AS count FROM providers WHERE status = 'VERIFIED' AND is_online`,
      ),
      this.pool.query<{ count: number }>(
        `SELECT count(*)::int AS count FROM offers WHERE status = 'OFFERED' AND expires_at > now()`,
      ),
      this.pool.query<{ count: number }>(
        `SELECT count(*)::int AS count FROM service_requests WHERE status = 'DISPUTED'`,
      ),
      this.pool.query<{ count: number }>(
        `SELECT count(*)::int AS count FROM request_ratings WHERE report IS NOT NULL`,
      ),
      this.pool.query<{ created: number; completed: number }>(
        `SELECT
           (SELECT count(*)::int FROM service_requests WHERE created_at >= date_trunc('day', now())) AS created,
           (SELECT count(*)::int FROM request_status_history
             WHERE to_status = 'DONE' AND created_at >= date_trunc('day', now())) AS completed`,
      ),
    ]);
    return {
      requests: Object.fromEntries(requests.rows.map((row) => [row.status, row.count])),
      providers: Object.fromEntries(providers.rows.map((row) => [row.status, row.count])),
      onlineProviders: online.rows[0]?.count ?? 0,
      openOffers: offers.rows[0]?.count ?? 0,
      openDisputes: disputes.rows[0]?.count ?? 0,
      reportedRatings: ratings.rows[0]?.count ?? 0,
      today: {
        requestsCreated: today.rows[0]?.created ?? 0,
        completed: today.rows[0]?.completed ?? 0,
      },
    };
  }

  /**
   * The live map: active requests and online providers, both COARSE.
   *
   * The admin dashboard is trusted with positions, but it does not need metres: dispatch works on the
   * stored position, and a map that shows the city block is enough to run the board. Three decimals
   * is the same precision the platform stores for an idle provider (docs/SECURITY.md §5), and a
   * screenshot of the dashboard is then no more precise than one of the customer's map.
   */
  async live(caller: Caller): Promise<{
    generatedAt: Date;
    requests: readonly {
      requestId: string;
      status: string;
      pickup: { lat: number; lng: number } | null;
      providerName: string | null;
      providerClass: string | null;
      providerPosition: { lat: number; lng: number } | null;
    }[];
    providers: readonly {
      providerId: string;
      legalName: string;
      providerClass: string;
      position: { lat: number; lng: number } | null;
    }[];
  }> {
    this.assertStaff(caller);
    const [requests, providers] = await Promise.all([
      this.pool.query<{
        request_id: string;
        status: string;
        pickup_lat: number | null;
        pickup_lng: number | null;
        legal_name: string | null;
        provider_class: string | null;
        provider_lat: number | null;
        provider_lng: number | null;
      }>(
        `SELECT r.id AS request_id, r.status::text AS status,
                ST_Y(r.pickup::geometry) AS pickup_lat, ST_X(r.pickup::geometry) AS pickup_lng,
                p.legal_name, p.provider_class::text AS provider_class,
                ST_Y(p.last_position::geometry) AS provider_lat,
                ST_X(p.last_position::geometry) AS provider_lng
           FROM service_requests r
           LEFT JOIN offers o ON o.request_id = r.id AND o.status = 'ACCEPTED'
           LEFT JOIN providers p ON p.id = o.provider_id
          WHERE r.status::text IN
                ('SEARCHING','OFFERED','ACCEPTED','EN_ROUTE','ARRIVED','LOADING','IN_PROGRESS')
          ORDER BY r.updated_at DESC
          LIMIT 100`,
      ),
      this.pool.query<{
        id: string;
        legal_name: string;
        provider_class: string;
        lat: number | null;
        lng: number | null;
      }>(
        `SELECT id, legal_name, provider_class::text AS provider_class,
                ST_Y(last_position::geometry) AS lat, ST_X(last_position::geometry) AS lng
           FROM providers
          WHERE status = 'VERIFIED' AND is_online AND last_position IS NOT NULL
          ORDER BY last_position_at DESC NULLS LAST
          LIMIT 500`,
      ),
    ]);
    return {
      generatedAt: new Date(),
      requests: requests.rows.map((row) => ({
        requestId: row.request_id,
        status: row.status,
        pickup:
          row.pickup_lat === null || row.pickup_lng === null
            ? null
            : coarse(row.pickup_lat, row.pickup_lng),
        providerName: row.legal_name,
        providerClass: row.provider_class,
        providerPosition:
          row.provider_lat === null || row.provider_lng === null
            ? null
            : coarse(row.provider_lat, row.provider_lng),
      })),
      providers: providers.rows.map((row) => ({
        providerId: row.id,
        legalName: row.legal_name,
        providerClass: row.provider_class,
        position: row.lat === null || row.lng === null ? null : coarse(row.lat, row.lng),
      })),
    };
  }

  // ── tariffs ───────────────────────────────────────────────────────────────────────────────────

  /** The tariff in force and the recent versions, so a change is visible with its history. */
  async tariffs(caller: Caller): Promise<{
    current: TariffView | null;
    versions: readonly TariffView[];
  }> {
    this.assertStaff(caller);
    const result = await this.pool.query<TariffRow>(
      `SELECT * FROM tariffs ORDER BY effective_from DESC, version DESC LIMIT 20`,
    );
    const versions = result.rows.map(toTariffView);
    return { current: versions.find((version) => version.effectiveTo === null) ?? null, versions };
  }

  /**
   * Create a new tariff version with the hard cap (ADR-0010).
   *
   * A version, never an edit: requests point at the version their snapshot froze, so changing a row
   * would change the past. The previous version is closed at `now()` in the same transaction, and the
   * GiST exclusion constraint refuses an overlap if two calls race.
   */
  async createTariff(caller: Caller, draft: TariffDraft): Promise<TariffView> {
    this.assertAdmin(caller);
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      // One tariff writer at a time. Row locks only serialise when a row exists; two concurrent
      // FIRST versions would both read max(version)+1 and one would hit the unique constraint as a
      // 500 (Phase 5 review, nit). A transaction advisory lock is the cheap, correct answer.
      await client.query("SELECT pg_advisory_xact_lock(hashtext('roadhelp:tariffs'))");
      const current = await client.query<TariffRow>(
        `SELECT * FROM tariffs WHERE effective_to IS NULL ORDER BY effective_from DESC LIMIT 1 FOR UPDATE`,
      );
      const key = current.rows[0]?.tariff_key ?? "base";
      const nextVersion = await client.query<{ next: number }>(
        `SELECT coalesce(max(version), 0) + 1 AS next FROM tariffs`,
      );
      const version = nextVersion.rows[0]?.next ?? 1;
      const name = draft.name ?? `Tarif ${String(version)}`;
      // CLOSE THE CURRENT VERSION BEFORE INSERTING. The GiST exclusion constraint is checked when
      // the new row is inserted, so a still-open previous version is an overlap even though this
      // transaction would close it two statements later (found by this phase's integration test).
      if (current.rows[0] !== undefined) {
        await client.query(`UPDATE tariffs SET effective_to = now() WHERE id = $1`, [
          current.rows[0].id,
        ]);
      }
      const inserted = await client.query<TariffRow>(
        `INSERT INTO tariffs
           (tariff_key, name, version, currency, base_fare_minor, per_km_minor, min_fare_minor,
            max_fare_minor, cancel_fee_minor, grace_window_seconds, night_surcharge_bp,
            remote_surcharge_bp, remote_threshold_km, night_window_start_hour,
            night_window_end_hour, effective_from, created_by)
         VALUES ($1, $2, $3, 'DZD', $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, now(), $15)
         RETURNING *`,
        [
          key,
          name,
          version,
          draft.baseFareMinor,
          draft.perKmMinor,
          draft.minFareMinor,
          draft.maxFareMinor,
          draft.cancelFeeMinor,
          draft.graceWindowSeconds,
          draft.nightSurchargeBp,
          draft.remoteSurchargeBp,
          draft.remoteThresholdKm,
          draft.nightWindowStartHour,
          draft.nightWindowEndHour,
          caller.userId,
        ],
      );
      const created = inserted.rows[0];
      if (created === undefined) throw new Error("the tariff insert returned no row");

      // A TARIFF WITHOUT VEHICLE-CLASS MULTIPLIERS CANNOT PRICE ANYTHING. They live in
      // tariff_vehicle_classes, a separate table, and the admin form changes fares only; copying the
      // predecessor's multipliers keeps the new version complete. Found by the Phase 5 browser test:
      // the dashboard created a version, and the customer flow then got 400 "vehicleClassMultipliersBp
      // is missing the MOTORBIKE class" — a broken active tariff is an outage, not a bad test.
      const copied =
        current.rows[0] === undefined
          ? { rowCount: 0 }
          : await client.query(
              `INSERT INTO tariff_vehicle_classes (tariff_id, vehicle_class, multiplier_bp)
               SELECT $1, vehicle_class, multiplier_bp
                 FROM tariff_vehicle_classes WHERE tariff_id = $2`,
              [created.id, current.rows[0].id],
            );
      if ((copied.rowCount ?? 0) === 0) {
        throw new DomainError(
          "conflict",
          "cannot create a tariff version: the version in force has no vehicle-class multipliers to carry forward",
        );
      }

      await this.audit.recordUsing(client, {
        action: AuditAction.tariffVersionCreated,
        entityType: "tariff",
        entityId: created.id,
        actorId: caller.userId,
        actorRole: caller.role,
        before: current.rows[0] === undefined ? null : { version: current.rows[0].version },
        after: toTariffView(created),
        ip: caller.ip ?? null,
        userAgent: caller.userAgent ?? null,
      });

      await client.query("COMMIT");
      return toTariffView({ ...created, effective_to: null });
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }

  // ── disputes ─────────────────────────────────────────────────────────────────────────────────

  /** Open disputes: a disputed request, or a rating whose customer wrote a report. */
  async disputes(caller: Caller): Promise<{
    items: readonly {
      requestId: string;
      status: string;
      stars: number | null;
      report: string | null;
      reportedAt: Date | null;
      priceTotalMinor: number | null;
      currency: string | null;
      providerName: string | null;
    }[];
  }> {
    this.assertStaff(caller);
    const result = await this.pool.query<{
      request_id: string;
      status: string;
      stars: number | null;
      report: string | null;
      reported_at: Date | null;
      price_total: string | null;
      currency: string | null;
      legal_name: string | null;
    }>(
      `SELECT r.id AS request_id, r.status::text AS status, rt.stars, rt.report,
              rt.created_at AS reported_at,
              COALESCE(r.agreed_price_minor, (r.price_snapshot->>'totalMinor')::int) AS price_total,
              r.price_snapshot->>'currency'  AS currency,
              p.legal_name
         FROM service_requests r
         LEFT JOIN request_ratings rt ON rt.request_id = r.id
         LEFT JOIN offers o ON o.request_id = r.id AND o.status = 'ACCEPTED'
         LEFT JOIN providers p ON p.id = o.provider_id
        WHERE (rt.report IS NOT NULL OR r.status = 'DISPUTED')
          AND r.status <> 'RESOLVED'
        ORDER BY coalesce(rt.created_at, r.updated_at) DESC
        LIMIT 100`,
    );
    return {
      items: result.rows.map((row) => ({
        requestId: row.request_id,
        status: row.status,
        stars: row.stars,
        report: row.report,
        reportedAt: row.reported_at,
        priceTotalMinor: row.price_total === null ? null : Number(row.price_total),
        currency: row.currency,
        providerName: row.legal_name,
      })),
    };
  }

  /**
   * Open a dispute on a finished request, or resolve a disputed one.
   *
   * The transition goes through `RequestStateMachine`, so the shared table, the database trigger and
   * the history row agree; the audit row is written in the SAME transaction. The state machine's
   * actor vocabulary has ADMIN for all staff — a moderator's decision is recorded in the audit as
   * MODERATOR, which is the table that needs the distinction.
   */
  async transitionDispute(
    caller: Caller,
    requestId: string,
    action: "open" | "resolve",
    input: DisputeAction,
  ): Promise<{ requestId: string; status: RequestStatus }> {
    this.assertStaff(caller);
    const to: RequestStatus = action === "open" ? "DISPUTED" : "RESOLVED";
    const from: RequestStatus = action === "open" ? "DONE" : "DISPUTED";
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      const existing = await client.query<{ status: RequestStatus }>(
        `SELECT status FROM service_requests WHERE id = $1 FOR UPDATE`,
        [requestId],
      );
      if (existing.rows[0] === undefined) {
        throw new DomainError("not_found", `no request with id ${requestId}`);
      }
      const result = await this.state.transition(
        requestId,
        to,
        { id: caller.userId, role: "ADMIN" },
        { from, reason: input.reason },
        client,
      );
      if (!result.changed) {
        throw new DomainError(
          "conflict",
          `this request is not ${from}, so it cannot move to ${to}`,
        );
      }
      await this.audit.recordUsing(client, {
        action: action === "open" ? AuditAction.requestDisputed : AuditAction.requestResolved,
        entityType: "request",
        entityId: requestId,
        actorId: caller.userId,
        actorRole: caller.role,
        before: { status: from },
        after: { status: to, reason: input.reason },
        ip: caller.ip ?? null,
        userAgent: caller.userAgent ?? null,
      });
      await client.query("COMMIT");
      return { requestId, status: to };
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }

  // ── proposal bands and the market statistic (ADR-0017) ───────────────────────────────────────

  /** Every configured band, so the pricing screen can render the whole matrix. */
  async proposalRanges(caller: Caller): Promise<{
    readonly ranges: readonly {
      readonly serviceType: string;
      readonly vehicleClass: string;
      readonly enabled: boolean;
      readonly minBp: number;
      readonly maxBp: number;
      readonly updatedAt: string;
    }[];
  }> {
    this.assertStaff(caller);
    const result = await this.pool.query<{
      service_type: string;
      vehicle_class: string;
      enabled: boolean;
      min_bp: number;
      max_bp: number;
      updated_at: Date;
    }>(
      `SELECT service_type::text, vehicle_class::text, enabled, min_bp, max_bp, updated_at
         FROM proposal_ranges
        ORDER BY service_type, vehicle_class`,
    );
    return {
      ranges: result.rows.map((row) => ({
        serviceType: row.service_type,
        vehicleClass: row.vehicle_class,
        enabled: row.enabled === true,
        minBp: Number(row.min_bp),
        maxBp: Number(row.max_bp),
        updatedAt: row.updated_at.toISOString(),
      })),
    };
  }

  /** Change one band. Audited with the previous values, inside the same transaction. */
  async updateProposalRange(
    caller: Caller,
    serviceType: string,
    vehicleClass: string,
    input: ProposalRangeUpdate,
  ): Promise<{
    readonly serviceType: string;
    readonly vehicleClass: string;
    readonly enabled: boolean;
    readonly minBp: number;
    readonly maxBp: number;
  }> {
    this.assertAdmin(caller);
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      const existing = await client.query<{ enabled: boolean; min_bp: number; max_bp: number }>(
        `SELECT enabled, min_bp, max_bp FROM proposal_ranges
          WHERE service_type = $1::service_type AND vehicle_class = $2::vehicle_class
          FOR UPDATE`,
        [serviceType, vehicleClass],
      );
      const before = existing.rows[0] ?? null;
      if (before === null) {
        throw new DomainError("not_found", "no such service type and vehicle class pair");
      }
      await client.query(
        `UPDATE proposal_ranges
            SET enabled = $3, min_bp = $4, max_bp = $5, updated_by = $6, updated_at = now()
          WHERE service_type = $1::service_type AND vehicle_class = $2::vehicle_class`,
        [serviceType, vehicleClass, input.enabled, input.minBp, input.maxBp, caller.userId],
      );
      await this.audit.recordUsing(client, {
        action: AuditAction.proposalRangeUpdated,
        entityType: "proposal_range",
        entityId: `${serviceType}:${vehicleClass}`,
        actorId: caller.userId,
        actorRole: caller.role,
        before: {
          enabled: before.enabled === true,
          minBp: Number(before.min_bp),
          maxBp: Number(before.max_bp),
        },
        after: { enabled: input.enabled, minBp: input.minBp, maxBp: input.maxBp },
        ip: caller.ip ?? null,
        userAgent: caller.userAgent ?? null,
      });
      await client.query("COMMIT");
      return {
        serviceType,
        vehicleClass,
        enabled: input.enabled,
        minBp: input.minBp,
        maxBp: input.maxBp,
      };
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }

  /** The cached market statistic, with counts. Admins are allowed to see suppressed cells. */
  async marketStatistics(caller: Caller): Promise<unknown> {
    this.assertStaff(caller);
    const snapshot = await this.market.adminSnapshot();
    if (snapshot === null) {
      return { available: false, generatedAt: null, windowDays: 30, cells: [] };
    }
    return { available: true, ...snapshot };
  }

  // ── role guards ──────────────────────────────────────────────────────────────────────────────

  private assertStaff(caller: Caller): void {
    if (!STAFF.includes(caller.role)) {
      throw new DomainError("forbidden", "the admin dashboard is for staff accounts");
    }
  }

  private assertAdmin(caller: Caller): void {
    if (!FULL_ADMIN.includes(caller.role)) {
      throw new DomainError(
        "forbidden",
        "this action needs an administrator; a moderator can review, moderate and resolve disputes",
      );
    }
  }
}

/** The precision a dashboard position is reported at: the platform's own idle precision. */
function coarse(lat: number, lng: number): { lat: number; lng: number } {
  return { lat: Number(lat.toFixed(3)), lng: Number(lng.toFixed(3)) };
}

function toTariffView(row: TariffRow): TariffView {
  return {
    id: row.id,
    tariffKey: row.tariff_key,
    name: row.name,
    version: row.version,
    currency: row.currency,
    // pg returns bigint as strings; the API's money is a JSON number in minor units, and every fare
    // is far below Number.MAX_SAFE_INTEGER (the schema caps at 100 million).
    baseFareMinor: Number(row.base_fare_minor),
    perKmMinor: Number(row.per_km_minor),
    minFareMinor: Number(row.min_fare_minor),
    maxFareMinor: Number(row.max_fare_minor),
    cancelFeeMinor: Number(row.cancel_fee_minor),
    graceWindowSeconds: row.grace_window_seconds,
    nightSurchargeBp: row.night_surcharge_bp,
    remoteSurchargeBp: row.remote_surcharge_bp,
    remoteThresholdKm: row.remote_threshold_km,
    nightWindowStartHour: row.night_window_start_hour,
    nightWindowEndHour: row.night_window_end_hour,
    effectiveFrom: row.effective_from,
    effectiveTo: row.effective_to,
  };
}
