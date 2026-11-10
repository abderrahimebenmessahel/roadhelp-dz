/**
 * The provider document-verification surface.
 *
 *   GET  /v1/providers/me/verification            what this provider still owes, and what has been
 *                                                 reviewed (docs/API-DESIGN.md §2)
 *   POST /v1/providers/me/documents/upload-url    a pre-signed MinIO upload for one document
 *   POST /v1/providers/me/documents               record the upload (status PENDING)
 *
 * plus the administrator surface in `ProvidersAdminController`: the configurable requirements and the
 * document review queue.
 *
 * The vocabulary of every response is "reviewed and approved" and never "licence valid"
 * (docs/LEGAL-CHECKLIST.md §3): the platform records what an administrator reviewed and when, and it
 * does not certify anything.
 */

import { Body, Controller, Get, HttpCode, HttpStatus, Inject, Post } from "@nestjs/common";
import { CurrentCaller, requireCaller } from "../audit/caller.decorator.js";
import type { Caller } from "../audit/audit-log.service.js";
import { ProvidersService } from "./providers.service.js";
import { parseCreateDocumentUploadUrl, parseSubmitProviderDocument } from "./providers.schemas.js";

const CREATED = HttpStatus.CREATED;

@Controller("providers")
export class ProvidersController {
  constructor(@Inject(ProvidersService) private readonly providers: ProvidersService) {}

  /**
   * The caller's own verification status.
   *
   * This is the answer to "what else do you need from me?" and to the provider app's
   * `provider_not_verified` gate (docs/API-DESIGN.md §2): `isComplete` and `missingDocumentTypes`.
   */
  @Get("me/verification")
  async verification(
    @CurrentCaller() caller: Caller | null,
  ): ReturnType<ProvidersService["verificationStatus"]> {
    return this.providers.verificationStatus(requireCaller(caller));
  }

  /** A pre-signed upload URL. The object key is minted here, so the client never names its own. */
  @Post("me/documents/upload-url")
  async createUploadUrl(
    @Body() body: unknown,
    @CurrentCaller() caller: Caller | null,
  ): ReturnType<ProvidersService["createUploadUrl"]> {
    return this.providers.createUploadUrl(
      parseCreateDocumentUploadUrl(body),
      requireCaller(caller),
    );
  }

  /** Record that the bytes were uploaded. The row starts PENDING; nothing is approved here. */
  @Post("me/documents")
  @HttpCode(CREATED)
  async submitDocument(
    @Body() body: unknown,
    @CurrentCaller() caller: Caller | null,
  ): ReturnType<ProvidersService["submitDocument"]> {
    return this.providers.submitDocument(parseSubmitProviderDocument(body), requireCaller(caller));
  }
}
