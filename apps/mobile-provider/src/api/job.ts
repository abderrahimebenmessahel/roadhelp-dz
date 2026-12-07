/**
 * The job screen's logic: which transition is next, and whether the provider may make it.
 *
 * The state machine itself lives in `@roadhelp/shared` and the DATABASE enforces it (migration 007's
 * trigger refuses an illegal UPDATE), so nothing here reimplements a rule. What this module answers
 * is the screen's question: "what can I press next".
 *
 * The transitions a provider drives are the state machine's own, in its own order
 * (packages/shared/src/request-state-machine.ts):
 *
 *   ACCEPTED → EN_ROUTE → ARRIVED → {LOADING | IN_PROGRESS} → DONE
 *
 * and a provider may also RELEASE a held job back to SEARCHING (`CANCELLED`), which queues a fresh
 * dispatch round — the customer is never left believing a provider who has in fact gone. That is a
 * separate action from "the next step", because releasing is the uncommon path and must not sit
 * beside the primary button by accident.
 */

import { canTransition, type ProviderClass, type RequestStatus } from "@roadhelp/shared";
import type { ProviderJobStatus } from "@roadhelp/api-client";

/** The statuses a provider holds, and therefore may move (mirrors PROVIDER_HELD_STATUSES). */
const HELD: readonly RequestStatus[] = [
  "ACCEPTED",
  "EN_ROUTE",
  "ARRIVED",
  "LOADING",
  "IN_PROGRESS",
];

/** True when this provider currently holds the job. */
export function isHeld(status: RequestStatus): boolean {
  return HELD.includes(status);
}

/**
 * True when this provider's arrival means a vehicle is about to be LOADED onto their truck.
 *
 * The rule is the provider's own class, not the customer's problem: a `FLAT_TYRE` served by a
 * `VULCANISATEUR` is worked on where it stands (IN_PROGRESS), and the same tyre served by a tow truck
 * is a job the truck carries away (LOADING). Inferring it from the problem type would send a
 * vulcanisateur through a loading step they do not have, and a provider's class is a fact the
 * platform already holds — it is how dispatch matched them in the first place.
 */
export function loadsVehicle(providerClass: ProviderClass): boolean {
  return providerClass === "TOW_TRUCK";
}

/**
 * The next status, for the primary button.
 *
 * Null when there is no next step — `DONE` has none, and neither does a request that was released.
 */
export function nextStatus(
  status: RequestStatus,
  context: { readonly providerClass: ProviderClass },
): ProviderJobStatus | null {
  switch (status) {
    case "ACCEPTED":
      return "EN_ROUTE";
    case "EN_ROUTE":
      return "ARRIVED";
    case "ARRIVED":
      return loadsVehicle(context.providerClass) ? "LOADING" : "IN_PROGRESS";
    case "LOADING":
    case "IN_PROGRESS":
      return "DONE";
    default:
      return null;
  }
}

/** True when the provider may drive a transition from this status. The machine must agree too. */
export function canMove(from: RequestStatus, to: RequestStatus): boolean {
  return canTransition(from, to);
}

/**
 * The navigation hand-off is offered from `ACCEPTED` onwards: a provider who has not left yet is the
 * one who needs directions, and one who has arrived no longer does.
 */
export function shouldOfferNavigation(status: RequestStatus): boolean {
  return status === "ACCEPTED" || status === "EN_ROUTE";
}
