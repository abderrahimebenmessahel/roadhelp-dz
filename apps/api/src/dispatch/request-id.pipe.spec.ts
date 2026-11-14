/**
 * The request-id pipe.
 *
 * WHAT IT GUARDS: a request id reaches SQL as `o.request_id = $2`, a uuid column. Nest's own
 * ParseUUIDPipe answers a bad one with a framework 400; this one answers with the app's own
 * problem-details body, so a client sees ONE error shape across the whole API (AGENTS.md §2.8). The
 * test that matters is that a real uuid passes through untouched — a pipe that rejected everything
 * would also "reject garbage".
 */

import { describe, expect, it } from "vitest";
import { ValidationError } from "@roadhelp/shared";
import { RequestIdPipe } from "./request-id.pipe.js";

const UUID = "3f6b1c2e-8d4a-4f7b-9c1e-0a2b3c4d5e6f";

describe("RequestIdPipe", () => {
  const pipe = new RequestIdPipe();
  const metadata = { type: "param" as const, metatype: String, data: "id" };

  it("passes a real uuid through untouched", () => {
    expect(pipe.transform(UUID, metadata)).toBe(UUID);
  });

  it("rejects a non-uuid with a ValidationError, not a framework error", () => {
    expect(() => pipe.transform("not-a-uuid", metadata)).toThrow(ValidationError);
  });

  it("rejects a uuid-like string with the wrong length", () => {
    expect(() => pipe.transform("3f6b1c2e-8d4a-4f7b-9c1e", metadata)).toThrow(ValidationError);
  });

  it("rejects an empty path segment", () => {
    expect(() => pipe.transform("", metadata)).toThrow(ValidationError);
  });
});
