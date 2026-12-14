/**
 * The trust-and-safety admin routes (docs/API-DESIGN.md §7).
 *
 *   GET  /v1/admin/queue?status=PENDING        the verification queue
 *   POST /v1/admin/providers/{id}/status       verify, suspend or ban — audited, offers cancelled
 *   GET  /v1/admin/audit                       the append-only trail, filtered and paginated
 *   GET  /v1/admin/metrics                     the board's counts
 *   GET  /v1/admin/live                        active requests + online providers, COARSE positions
 *   GET  /v1/admin/tariffs                     the tariff in force and its versions
 *   POST /v1/admin/tariffs                     a new version carrying the hard cap
 *   GET  /v1/admin/disputes                    disputed requests and reported ratings
 *   POST /v1/admin/requests/{id}/dispute       open a dispute on a DONE request
 *   POST /v1/admin/requests/{id}/resolve       resolve a DISPUTED request
 *
 * These routes are NOT in `openapi.yaml` on purpose (docs/SECURITY.md §3): the published contract is
 * what third parties may call, and an internal dashboard is not a public API. Authorization is in
 * the service (FULL_ADMIN / STAFF), not in the UI, and `requireCaller` means an unauthenticated
 * request never reaches a query.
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
  Put,
  Query,
} from "@nestjs/common";
import {
  SERVICE_TYPES,
  VEHICLE_CLASSES,
  ValidationError,
  type ServiceType,
  type VehicleClass,
} from "@roadhelp/shared";
import { CurrentCaller, requireCaller } from "../audit/caller.decorator.js";
import { Roles } from "../auth/auth.guard.js";
import { assertResourceId } from "../audit/resource-ids.js";
import type { Caller } from "../audit/audit-log.service.js";
import { AdminService } from "./admin.service.js";
import {
  AuditQuerySchema,
  DisputeActionSchema,
  ProviderStatusUpdateSchema,
  ProposalRangeUpdateSchema,
  QueueQuerySchema,
  TariffDraftSchema,
  type AuditQuery,
  type DisputeAction,
  type ProviderStatusUpdate,
  type ProposalRangeUpdate,
  type QueueQuery,
  type TariffDraft,
} from "./admin.schemas.js";

const OK = HttpStatus.OK;

@Controller("admin")
// Defense in depth: the guard refuses a non-staff token before the service runs, and the service
// asserts the narrower matrix again. A route marked with its own @Roles overrides this one.
@Roles("ADMIN", "SUPER_ADMIN", "MODERATOR")
export class AdminController {
  constructor(@Inject(AdminService) private readonly admin: AdminService) {}

  @Get("queue")
  async queue(
    @Query() query: unknown,
    @CurrentCaller() caller: Caller | null,
  ): ReturnType<AdminService["queue"]> {
    return this.admin.queue(requireCaller(caller), parseQuery(query));
  }

  @Post("providers/:id/status")
  @Roles("ADMIN", "SUPER_ADMIN")
  @HttpCode(OK)
  async setProviderStatus(
    @Param("id") providerId: string,
    @Body() body: unknown,
    @CurrentCaller() caller: Caller | null,
  ): ReturnType<AdminService["setProviderStatus"]> {
    return this.admin.setProviderStatus(
      requireCaller(caller),
      assertResourceId(providerId, "provider"),
      parseStatusUpdate(body),
    );
  }

  @Get("proposal-ranges")
  async proposalRanges(
    @CurrentCaller() caller: Caller | null,
  ): ReturnType<AdminService["proposalRanges"]> {
    return this.admin.proposalRanges(requireCaller(caller));
  }

  @Put("proposal-ranges/:serviceType/:vehicleClass")
  @Roles("ADMIN", "SUPER_ADMIN")
  @HttpCode(OK)
  async updateProposalRange(
    @Param("serviceType") rawServiceType: string,
    @Param("vehicleClass") rawVehicleClass: string,
    @Body() body: unknown,
    @CurrentCaller() caller: Caller | null,
  ): ReturnType<AdminService["updateProposalRange"]> {
    const { serviceType, vehicleClass } = parseRangeTarget(rawServiceType, rawVehicleClass);
    return this.admin.updateProposalRange(
      requireCaller(caller),
      serviceType,
      vehicleClass,
      parseRangeUpdate(body),
    );
  }

  @Get("market-stats")
  async marketStats(@CurrentCaller() caller: Caller | null): Promise<unknown> {
    return this.admin.marketStatistics(requireCaller(caller));
  }

  @Get("audit")
  async audit(
    @Query() query: unknown,
    @CurrentCaller() caller: Caller | null,
  ): ReturnType<AdminService["auditTrail"]> {
    return this.admin.auditTrail(requireCaller(caller), parseAuditQuery(query));
  }

  @Get("metrics")
  async metrics(@CurrentCaller() caller: Caller | null): ReturnType<AdminService["metrics"]> {
    return this.admin.metrics(requireCaller(caller));
  }

  @Get("live")
  async live(@CurrentCaller() caller: Caller | null): ReturnType<AdminService["live"]> {
    return this.admin.live(requireCaller(caller));
  }

  @Get("tariffs")
  async tariffs(@CurrentCaller() caller: Caller | null): ReturnType<AdminService["tariffs"]> {
    return this.admin.tariffs(requireCaller(caller));
  }

  @Post("tariffs")
  @Roles("ADMIN", "SUPER_ADMIN")
  @HttpCode(OK)
  async createTariff(
    @Body() body: unknown,
    @CurrentCaller() caller: Caller | null,
  ): ReturnType<AdminService["createTariff"]> {
    return this.admin.createTariff(requireCaller(caller), parseTariff(body));
  }

  @Get("disputes")
  async disputes(@CurrentCaller() caller: Caller | null): ReturnType<AdminService["disputes"]> {
    return this.admin.disputes(requireCaller(caller));
  }

  @Post("requests/:id/dispute")
  @HttpCode(OK)
  async openDispute(
    @Param("id") requestId: string,
    @Body() body: unknown,
    @CurrentCaller() caller: Caller | null,
  ): ReturnType<AdminService["transitionDispute"]> {
    return this.admin.transitionDispute(
      requireCaller(caller),
      assertResourceId(requestId, "request"),
      "open",
      parseDispute(body),
    );
  }

  @Post("requests/:id/resolve")
  @HttpCode(OK)
  async resolveDispute(
    @Param("id") requestId: string,
    @Body() body: unknown,
    @CurrentCaller() caller: Caller | null,
  ): ReturnType<AdminService["transitionDispute"]> {
    return this.admin.transitionDispute(
      requireCaller(caller),
      assertResourceId(requestId, "request"),
      "resolve",
      parseDispute(body),
    );
  }
}

/** The pricing matrix's two path segments, checked against the shared enums before SQL. */
function parseRangeTarget(
  rawServiceType: string,
  rawVehicleClass: string,
): { readonly serviceType: ServiceType; readonly vehicleClass: VehicleClass } {
  const serviceType = SERVICE_TYPES.find((candidate) => candidate === rawServiceType);
  const vehicleClass = VEHICLE_CLASSES.find((candidate) => candidate === rawVehicleClass);
  if (serviceType === undefined || vehicleClass === undefined) {
    throw new ValidationError("unknown service type or vehicle class");
  }
  return { serviceType, vehicleClass };
}

function parseRangeUpdate(value: unknown): ProposalRangeUpdate {
  const parsed = ProposalRangeUpdateSchema.safeParse(value);
  if (!parsed.success) {
    throw new ValidationError(
      `invalid proposal range: ${parsed.error.issues[0]?.message ?? "invalid"}`,
      { issues: parsed.error.issues },
    );
  }
  return parsed.data;
}

/** Query objects arrive as strings; the schemas coerce and reject unknown keys. */
function parseQuery(value: unknown): QueueQuery {
  const parsed = QueueQuerySchema.safeParse(value);
  if (!parsed.success) {
    throw new ValidationError(
      `invalid queue query: ${parsed.error.issues[0]?.message ?? "invalid"}`,
    );
  }
  return parsed.data;
}

function parseAuditQuery(value: unknown): AuditQuery {
  const parsed = AuditQuerySchema.safeParse(value);
  if (!parsed.success) {
    throw new ValidationError(
      `invalid audit query: ${parsed.error.issues[0]?.message ?? "invalid"}`,
    );
  }
  return parsed.data;
}

function parseStatusUpdate(value: unknown): ProviderStatusUpdate {
  const parsed = ProviderStatusUpdateSchema.safeParse(value);
  if (!parsed.success) {
    throw new ValidationError(
      `invalid status update: ${parsed.error.issues[0]?.message ?? "invalid"}`,
    );
  }
  return parsed.data;
}

function parseTariff(value: unknown): TariffDraft {
  const parsed = TariffDraftSchema.safeParse(value);
  if (!parsed.success) {
    throw new ValidationError(`invalid tariff: ${parsed.error.issues[0]?.message ?? "invalid"}`);
  }
  return parsed.data;
}

function parseDispute(value: unknown): DisputeAction {
  const parsed = DisputeActionSchema.safeParse(value);
  if (!parsed.success) {
    throw new ValidationError(`invalid dispute: ${parsed.error.issues[0]?.message ?? "invalid"}`);
  }
  return parsed.data;
}
