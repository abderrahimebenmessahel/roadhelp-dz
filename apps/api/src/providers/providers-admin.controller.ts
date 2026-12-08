/**
 * The administrator surface for provider document verification.
 *
 *   GET    /v1/admin/document-requirements            the configured list (optionally by class)
 *   POST   /v1/admin/document-requirements            add a document type — a ROW, never a migration
 *   PATCH  /v1/admin/document-requirements/{id}       change its configuration
 *   POST   /v1/admin/document-requirements/{id}/deactivate   retire it without deleting history
 *   GET    /v1/admin/providers/{id}/verification      one provider's status, for the review queue
 *   POST   /v1/admin/documents/{id}/review            approve or reject, with a mandatory reason
 *   POST   /v1/admin/documents/{id}/download-url      a short-lived pre-signed read of the document
 *
 * Reads and document decisions are staff-only (ADMIN/SUPER_ADMIN/MODERATOR); configuring the
 * requirements is an administrator's action, marked per route. Every mutation writes an audit row.
 * The published `openapi.yaml` deliberately excludes them (docs/SECURITY.md §3).
 */

import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Inject,
  Param,
  Patch,
  Post,
  Query,
} from "@nestjs/common";
import { DomainError } from "@roadhelp/shared";
import { CurrentCaller, requireCaller } from "../audit/caller.decorator.js";
import { Roles } from "../auth/auth.guard.js";
import { assertResourceId } from "../audit/resource-ids.js";
import type { Caller } from "../audit/audit-log.service.js";
import { ProvidersService } from "./providers.service.js";
import {
  parseCreateDocumentRequirement,
  parseReviewProviderDocument,
  parseUpdateDocumentRequirement,
} from "./providers.schemas.js";
import { PROVIDER_CLASSES, type ProviderClass } from "@roadhelp/shared";

const OK = HttpStatus.OK;

@Controller("admin")
@Roles("ADMIN", "SUPER_ADMIN", "MODERATOR")
export class ProvidersAdminController {
  constructor(@Inject(ProvidersService) private readonly providers: ProvidersService) {}

  /**
   * The configured requirements.
   *
   * `providerClass` narrows to the requirements that apply to that class (plus the class-wide ones).
   * This is the list a lawyer's answer changes, so it is read at request time and cached nowhere.
   */
  @Get("document-requirements")
  @Roles("ADMIN", "SUPER_ADMIN")
  async listRequirements(
    @Query("providerClass") providerClass: string | undefined,
    @CurrentCaller() caller: Caller | null,
  ): ReturnType<ProvidersService["listRequirements"]> {
    return this.providers.listRequirements(
      requireCaller(caller),
      parseProviderClass(providerClass),
    );
  }

  @Post("document-requirements")
  @Roles("ADMIN", "SUPER_ADMIN")
  @HttpCode(OK)
  async createRequirement(
    @Body() body: unknown,
    @CurrentCaller() caller: Caller | null,
  ): ReturnType<ProvidersService["createRequirement"]> {
    return this.providers.createRequirement(
      parseCreateDocumentRequirement(body),
      requireCaller(caller),
    );
  }

  @Patch("document-requirements/:id")
  @Roles("ADMIN", "SUPER_ADMIN")
  async updateRequirement(
    @Param("id") requirementId: string,
    @Body() body: unknown,
    @CurrentCaller() caller: Caller | null,
  ): ReturnType<ProvidersService["updateRequirement"]> {
    return this.providers.updateRequirement(
      assertResourceId(requirementId, "document requirement"),
      parseUpdateDocumentRequirement(body),
      requireCaller(caller),
    );
  }

  // 200, not the POST default of 201: deactivating a row is not creating one.
  @Post("document-requirements/:id/deactivate")
  @Roles("ADMIN", "SUPER_ADMIN")
  @HttpCode(HttpStatus.OK)
  async deactivateRequirement(
    @Param("id") requirementId: string,
    @CurrentCaller() caller: Caller | null,
  ): ReturnType<ProvidersService["deactivateRequirement"]> {
    return this.providers.deactivateRequirement(
      assertResourceId(requirementId, "document requirement"),
      requireCaller(caller),
    );
  }

  @Get("providers/:id/verification")
  async providerVerification(
    @Param("id") providerId: string,
    @CurrentCaller() caller: Caller | null,
  ): ReturnType<ProvidersService["verificationStatus"]> {
    return this.providers.verificationStatus(
      requireCaller(caller),
      assertResourceId(providerId, "provider"),
    );
  }

  @Post("documents/:id/review")
  @HttpCode(HttpStatus.OK)
  async reviewDocument(
    @Param("id") documentId: string,
    @Body() body: unknown,
    @CurrentCaller() caller: Caller | null,
  ): ReturnType<ProvidersService["reviewDocument"]> {
    return this.providers.reviewDocument(
      assertResourceId(documentId, "provider document"),
      parseReviewProviderDocument(body),
      requireCaller(caller),
    );
  }

  @Post("documents/:id/download-url")
  @HttpCode(HttpStatus.OK)
  async createDownloadUrl(
    @Param("id") documentId: string,
    @CurrentCaller() caller: Caller | null,
  ): ReturnType<ProvidersService["createDownloadUrl"]> {
    return this.providers.createDownloadUrl(
      assertResourceId(documentId, "provider document"),
      requireCaller(caller),
    );
  }
}

/** `providerClass` is an optional filter; anything that is not one of the four classes is a 400. */
function parseProviderClass(value: string | undefined): ProviderClass | undefined {
  if (value === undefined || value.length === 0) return undefined;
  if (!(PROVIDER_CLASSES as readonly string[]).includes(value)) {
    throw new DomainError(
      "invalid_input",
      `providerClass must be one of ${PROVIDER_CLASSES.join(", ")}`,
    );
  }
  return value as ProviderClass;
}
