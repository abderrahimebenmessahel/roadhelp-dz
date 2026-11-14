/**
 * The path-parameter validation for the request routes.
 *
 * A request id is a uuid column. Nest's default `ParseUUIDPipe` answers a bad one with 400, which
 * is the right outcome, but it does not go through the app's own problem-details shape — so a client
 * sees a framework error rather than the contract's own (AGENTS.md §2.8: fail closed, and never leak
 * internals). This pipe wraps the parse in a ValidationError the filter already knows how to render,
 * which keeps one error shape across the whole API.
 */

import { Injectable, type ArgumentMetadata, type PipeTransform } from "@nestjs/common";
import { ValidationError } from "@roadhelp/shared";
import { z } from "zod";

const RequestIdSchema = z.string().uuid("a request id must be a uuid");

@Injectable()
export class RequestIdPipe implements PipeTransform<string, string> {
  transform(value: string, _metadata: ArgumentMetadata): string {
    const parsed = RequestIdSchema.safeParse(value);
    if (!parsed.success) {
      throw new ValidationError("the request id in the path is not a uuid");
    }
    return parsed.data;
  }
}
