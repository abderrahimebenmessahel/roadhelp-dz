/**
 * The correlation id every problem document and every error log line carries.
 *
 * Why it is a middleware and not something the filter invents: `ProblemDetailsFilter` reads
 * `request.requestId` and puts it in the body it sends the client AND in the line it logs
 * server-side. Until now nothing ever set that field, so every `requestId` came back as `undefined`
 * — dropped by JSON.stringify — while the body still promised "this incident was logged with a
 * request id". A driver reading that promise to a support agent, and the agent finding "request
 * undefined" in the log, is a support loop that cannot converge.
 *
 * The rule it implements: an inbound `x-request-id` is honoured (a proxy or a partner may already be
 * tracing the call), and one is minted when absent. The value is capped and sanitised because it is
 * echoed into a log line and a response header, and an arbitrary string in either is a header- or
 * log-injection vector (docs/SECURITY.md §3).
 */

import { randomUUID } from "node:crypto";
import type { NextFunction, Request, Response } from "express";

/** A request id this correlation is willing to echo back, or null to mint instead. */
function usableInboundId(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  // A uuid, or an operator's own opaque token of a sane length: printable, no whitespace, bounded.
  if (trimmed.length === 0 || trimmed.length > 128) return null;
  return /^[\w.:-]+$/.test(trimmed) ? trimmed : null;
}

/** Express middleware that stamps the correlation id onto every request. */
export function requestIdLogger(): (req: Request, res: Response, next: NextFunction) => void {
  return (req: Request, res: Response, next: NextFunction): void => {
    const inbound = req.headers["x-request-id"];
    const requestId =
      usableInboundId(Array.isArray(inbound) ? inbound[0] : inbound) ?? randomUUID();
    (req as Request & { requestId: string }).requestId = requestId;
    // Echoed so a client that sent one can correlate without parsing the body.
    res.setHeader("x-request-id", requestId);
    next();
  };
}
