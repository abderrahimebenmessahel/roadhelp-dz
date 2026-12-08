/**
 * The community directory's HTTP surface (docs/API-DESIGN.md §6).
 *
 * Two controllers, deliberately: `DirectoryController` is the public surface, and
 * `DirectoryAdminController` is everything an administrator does. Splitting them keeps the admin
 * routes in one file a reviewer can read as "the whole moderation surface", and keeps them out of the
 * public `openapi.yaml` — docs/SECURITY.md §3 is explicit that "the published spec excludes admin
 * routes and internal diagnostics", so an admin path that leaked into the public spec would be a
 * finding, not a convenience.
 *
 * The controller does exactly three things: read the caller off the request, hand the raw body or
 * query to the service (which validates it with Zod and rejects unknown fields), and shape the
 * response. It contains no rules of its own, because a rule that lives in two places is a rule that
 * eventually disagrees with itself.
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
  Query,
} from "@nestjs/common";
import { CurrentCaller, requireCaller } from "../audit/caller.decorator.js";
import { Roles } from "../auth/auth.guard.js";
import { assertResourceId } from "../audit/resource-ids.js";
import type { Caller } from "../audit/audit-log.service.js";
import { DirectoryService } from "./directory.service.js";
import { MODERATION_QUEUE_LIMIT } from "./directory.schemas.js";
import {
  parseCreateDirectoryEntry,
  parseMarkDuplicateDirectoryEntry,
  parseRejectDirectoryEntry,
  parseReportDirectoryEntry,
  parseSearchDirectoryEntries,
} from "./directory.schemas.js";

/** `201` for a created resource, which is what POST means (RFC 9110 §9.3.3). */
const CREATED = HttpStatus.CREATED;

@Controller("directory")
export class DirectoryController {
  // `@Inject` is explicit rather than inferred: the test suites run through esbuild, which does not
  // emit `design:paramtypes` metadata, and an implicit constructor dependency would then resolve to
  // `undefined` in exactly the tests that are meant to catch that.
  constructor(@Inject(DirectoryService) private readonly directory: DirectoryService) {}

  /** Add an entry. It starts PENDING (or DUPLICATE), invisible until an administrator approves it. */
  @Post("entries")
  @HttpCode(CREATED)
  async createEntry(
    @Body() body: unknown,
    @CurrentCaller() caller: Caller | null,
  ): Promise<ReturnType<DirectoryService["createEntry"]>> {
    return this.directory.createEntry(parseCreateDirectoryEntry(body), requireCaller(caller));
  }

  /**
   * Search the approved entries. Public: no authentication is required to look at approved entries,
   * and a caller without a token simply gets masked phone numbers.
   */
  @Get("entries")
  async search(
    @Query() query: unknown,
    @CurrentCaller() caller: Caller | null,
  ): Promise<{ items: Awaited<ReturnType<DirectoryService["search"]>> }> {
    return { items: await this.directory.search(parseSearchDirectoryEntries(query), caller) };
  }

  @Get("entries/:id")
  async findById(
    @Param("id") entryId: string,
    @CurrentCaller() caller: Caller | null,
  ): Promise<ReturnType<DirectoryService["findById"]>> {
    return this.directory.findById(assertResourceId(entryId, "directory entry"), caller);
  }

  /** Report wrong data. Any authenticated caller, including the entry's own author. */
  @Post("entries/:id/reports")
  @HttpCode(CREATED)
  async reportEntry(
    @Param("id") entryId: string,
    @Body() body: unknown,
    @CurrentCaller() caller: Caller | null,
  ): Promise<ReturnType<DirectoryService["reportEntry"]>> {
    return this.directory.reportEntry(
      assertResourceId(entryId, "directory entry"),
      parseReportDirectoryEntry(body),
      requireCaller(caller),
    );
  }
}

/**
 * The moderation surface. Staff-only (ADMIN/SUPER_ADMIN/MODERATOR), audited, and deliberately
 * absent from the public spec.
 */
@Controller("admin/directory")
@Roles("ADMIN", "SUPER_ADMIN", "MODERATOR")
export class DirectoryAdminController {
  constructor(@Inject(DirectoryService) private readonly directory: DirectoryService) {}

  /**
   * The moderation queue. An ADMIN sees full phone numbers; a MODERATOR sees the masked form —
   * enough to identify the account, not enough to turn a shared desk machine into an address book.
   */
  @Get("entries")
  async listPending(
    @Query() query: unknown,
    @CurrentCaller() caller: Caller | null,
  ): Promise<{ items: Awaited<ReturnType<DirectoryService["listPendingForModeration"]>> }> {
    const parsed = parseSearchDirectoryEntries(query);
    // The queue is a fixed page: a moderation queue without a cursor is a queue nobody works through.
    return {
      items: await this.directory.listPendingForModeration(
        requireCaller(caller),
        Math.min(parsed.limit, MODERATION_QUEUE_LIMIT),
      ),
    };
  }

  // 200, not the POST default of 201: a moderation act is not the creation of a resource.
  @Post("entries/:id/approve")
  @HttpCode(HttpStatus.OK)
  async approve(
    @Param("id") entryId: string,
    @CurrentCaller() caller: Caller | null,
  ): Promise<ReturnType<DirectoryService["approve"]>> {
    return this.directory.approve(
      assertResourceId(entryId, "directory entry"),
      requireCaller(caller),
    );
  }

  @Post("entries/:id/reject")
  @HttpCode(HttpStatus.OK)
  async reject(
    @Param("id") entryId: string,
    @Body() body: unknown,
    @CurrentCaller() caller: Caller | null,
  ): Promise<ReturnType<DirectoryService["reject"]>> {
    return this.directory.reject(
      assertResourceId(entryId, "directory entry"),
      parseRejectDirectoryEntry(body).reason,
      requireCaller(caller),
    );
  }

  @Post("entries/:id/duplicate")
  @HttpCode(HttpStatus.OK)
  async markDuplicate(
    @Param("id") entryId: string,
    @Body() body: unknown,
    @CurrentCaller() caller: Caller | null,
  ): Promise<ReturnType<DirectoryService["markDuplicate"]>> {
    return this.directory.markDuplicate(
      assertResourceId(entryId, "directory entry"),
      parseMarkDuplicateDirectoryEntry(body).duplicateOfId,
      requireCaller(caller),
    );
  }
}
