/**
 * The request state machine — the single source of truth for job status.
 *
 * ADR: there is exactly one definition of the legal transitions and it lives here, in a pure module
 * with no framework and no database, so it can be tested exhaustively. Any state change anywhere in
 * the system (API, worker, simulator) goes through {@link assertTransition}.
 *
 * Mirror of docs/ARCHITECTURE.md §4. If you change one, change the other in the same commit.
 */

import { InvalidStateTransitionError } from "./errors.js";

export const REQUEST_STATUSES = [
  "DRAFT",
  "PENDING_PRICING",
  "AWAITING_CONFIRMATION",
  "SEARCHING",
  "OFFERED",
  "ACCEPTED",
  "EN_ROUTE",
  "ARRIVED",
  "LOADING",
  "IN_PROGRESS",
  "DONE",
  "CANCELLED",
  "DISPUTED",
  "RESOLVED",
] as const;
export type RequestStatus = (typeof REQUEST_STATUSES)[number];

export const ACTORS = ["CUSTOMER", "PROVIDER", "SYSTEM", "ADMIN"] as const;
export type Actor = (typeof ACTORS)[number];

const TRANSITIONS: Readonly<Record<RequestStatus, readonly RequestStatus[]>> = {
  DRAFT: ["PENDING_PRICING", "CANCELLED"],
  PENDING_PRICING: ["AWAITING_CONFIRMATION", "CANCELLED"],
  AWAITING_CONFIRMATION: ["SEARCHING", "PENDING_PRICING", "CANCELLED"],
  SEARCHING: ["OFFERED", "CANCELLED"],
  OFFERED: ["SEARCHING", "ACCEPTED", "CANCELLED"],
  ACCEPTED: ["EN_ROUTE", "SEARCHING", "CANCELLED"],
  EN_ROUTE: ["ARRIVED", "SEARCHING", "CANCELLED"],
  ARRIVED: ["LOADING", "IN_PROGRESS", "SEARCHING", "CANCELLED"],
  LOADING: ["DONE", "SEARCHING", "CANCELLED"],
  IN_PROGRESS: ["DONE", "SEARCHING", "CANCELLED"],
  DONE: ["DISPUTED"],
  CANCELLED: [],
  DISPUTED: ["RESOLVED"],
  RESOLVED: [],
};

/** The statuses from which nothing can change. */
export const TERMINAL_STATUSES: ReadonlySet<RequestStatus> = new Set<RequestStatus>([
  "CANCELLED",
  "RESOLVED",
]);

/** The statuses in which a provider currently holds the job. */
export const PROVIDER_HELD_STATUSES: ReadonlySet<RequestStatus> = new Set<RequestStatus>([
  "ACCEPTED",
  "EN_ROUTE",
  "ARRIVED",
  "LOADING",
  "IN_PROGRESS",
]);

export function isRequestStatus(value: unknown): value is RequestStatus {
  return typeof value === "string" && (REQUEST_STATUSES as readonly string[]).includes(value);
}

/** Legal targets from `from`. Empty for terminal states. */
export function nextStatuses(from: RequestStatus): readonly RequestStatus[] {
  if (!Object.hasOwn(TRANSITIONS, from)) {
    throw new InvalidStateTransitionError(`Unknown request status "${from}"`, String(from), "", []);
  }
  return TRANSITIONS[from];
}

export function canTransition(from: RequestStatus, to: RequestStatus): boolean {
  return TRANSITIONS[from].includes(to);
}

/**
 * Throw unless the transition is legal. The one entry point for every state change.
 *
 * @param from current status
 * @param to requested status
 * @param actor who is asking, used only for the error message
 */
export function assertTransition(from: RequestStatus, to: RequestStatus, actor: Actor): void {
  if (from === to) {
    throw new InvalidStateTransitionError(
      `Request is already in status "${to}"; a no-op transition is not a legal state change`,
      from,
      to,
      nextStatuses(from),
    );
  }
  if (!canTransition(from, to)) {
    throw new InvalidStateTransitionError(
      `Illegal request transition "${from}" -> "${to}" (requested by ${actor})`,
      from,
      to,
      nextStatuses(from),
    );
  }
}

/** The status the request returns to when a provider cancels after accepting (ADR-0015 re-dispatch). */
export function statusAfterProviderCancellation(from: RequestStatus): RequestStatus {
  if (!PROVIDER_HELD_STATUSES.has(from)) {
    throw new InvalidStateTransitionError(
      "A provider can only cancel a request they hold",
      from,
      "SEARCHING",
      nextStatuses(from),
    );
  }
  return "SEARCHING";
}

/** Statuses in which a customer may cancel under the documented rules. */
export function customerCancellableStatuses(): readonly RequestStatus[] {
  return [
    "PENDING_PRICING",
    "AWAITING_CONFIRMATION",
    "SEARCHING",
    "OFFERED",
    "ACCEPTED",
    "EN_ROUTE",
    "ARRIVED",
  ];
}

/** True when the request is in a state that the customer may cancel. */
export function isCustomerCancellable(from: RequestStatus): boolean {
  return customerCancellableStatuses().includes(from);
}
