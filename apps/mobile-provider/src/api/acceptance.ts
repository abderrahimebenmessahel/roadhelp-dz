/**
 * Accepting an offer, once — even when the provider taps twice.
 *
 * THE BUG THIS REPLACES, in order:
 *
 *  1. the app called accept, got `{requestId, status, pickup}`, and THREW THE ANSWER AWAY. It stored
 *     the offer but no job status, and the app only shows the job screen when a status exists — so
 *     the sheet vanished after the next poll and no job appeared;
 *  2. the second tap reached the server as "offer not OFFERED", got 409 `offer_already_taken`, and
 *     the app told the provider "another mechanic took it" about a job they were holding.
 *
 * The server now answers a repeat accept from the holder with the same 200 (packages/dispatch). This
 * module adds the client half so the fix holds even against an older server or a lost response:
 *
 *  - ONE idempotency key per offer, reused across retries of the same tap;
 *  - a 409 is resolved by reading the request. That route is authorised ONLY to the customer and to
 *    the provider whose offer is ACCEPTED (`requests.controller.ts` `assertCanRead`), so a 200 with a
 *    held status is proof that THIS provider holds the job; a 403 is proof it is someone else's;
 *  - anything else is classified (`failure.ts`) and returned, never swallowed.
 */

import type { AcceptedOffer, ProviderOffer, RequestDetail } from "@roadhelp/api-client";
import { apiCode, apiStatus } from "./errors";
import { classifyFailure, type FailureKind } from "./failure";
import { isHeld } from "./job";

/** What the caller must provide: the two calls, injected so a test needs no network. */
export interface AcceptDeps {
  readonly accept: (offerId: string, idempotencyKey: string) => Promise<AcceptedOffer>;
  /** Authorised only for the request's customer and the provider holding it. */
  readonly readRequest: (requestId: string) => Promise<RequestDetail>;
}

export type AcceptResult =
  | {
      readonly ok: true;
      readonly accepted: AcceptedOffer;
      /** `accept` = the server's answer; `already-held` = the 409-then-read fallback. */
      readonly via: "accept" | "already-held";
    }
  | { readonly ok: false; readonly kind: FailureKind; readonly code: string | null };

/** One key per offer. A double tap of the same sheet reuses it; a new offer gets a new key. */
const keys = new Map<string, string>();

export function idempotencyKeyFor(offerId: string): string {
  const existing = keys.get(offerId);
  if (existing !== undefined) return existing;
  const created = `${offerId}:${String(Date.now())}:${Math.random().toString(36).slice(2, 10)}`;
  keys.set(offerId, created);
  return created;
}

export function forgetOfferKey(offerId: string): void {
  keys.delete(offerId);
}

/**
 * Accept, resolving the same-provider repeat as success.
 *
 * A 409 is first re-read through the request: if the provider holds it, the answer is the job, not a
 * loss. If the read is refused (another provider holds it, or the request expired), the 409 stands and
 * its category is returned.
 */
export async function acceptOfferIdempotently(
  offer: ProviderOffer,
  deps: AcceptDeps,
): Promise<AcceptResult> {
  try {
    const accepted = await deps.accept(offer.offerId, idempotencyKeyFor(offer.offerId));
    forgetOfferKey(offer.offerId);
    return { ok: true, accepted, via: "accept" };
  } catch (cause) {
    const status = apiStatus(cause);
    if (status === 409 || apiCode(cause) === "offer_already_taken") {
      try {
        const detail = await deps.readRequest(offer.requestId);
        if (isHeld(detail.status)) {
          // The read only succeeds for the holder; this IS the job this provider already accepted.
          forgetOfferKey(offer.offerId);
          return {
            ok: true,
            via: "already-held",
            accepted: {
              requestId: detail.id,
              status: detail.status,
              pickup: offer.pickup,
              // The fallback path has only the offer's coarsened point. It exists for an older server
              // or a lost response; the normal accept answer carries the exact destination.
              destination: offer.destination,
            },
          };
        }
      } catch {
        // Not the holder: the 409 is a real loss. Fall through with the original failure.
      }
    }
    return { ok: false, kind: classifyFailure(cause), code: apiCode(cause) ?? null };
  }
}
