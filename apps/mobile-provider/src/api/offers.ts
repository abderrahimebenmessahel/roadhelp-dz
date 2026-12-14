/**
 * The offer an on-duty provider is answering.
 *
 * WHAT THIS MODULE IS FOR: an offer has a DEADLINE, and the deadline is the product. A provider who
 * reads a ping three minutes late has not been offered a job, they have been offered an accident —
 * so the countdown is computed from the server's own `expiresAt`, never from when the screen happened
 * to mount, and an expired offer shows as expired (with the "another provider took it" copy) rather
 * than as a button that will fail when pressed.
 *
 * The count is a function of the clock, and the clock is a parameter, so a test can prove "this offer
 * expired" without sleeping.
 */

import type { PriceSnapshot, ProviderOffer } from "@roadhelp/api-client";
import { apiCode } from "./errors";

/** What the offers screen holds: the server's offer, and how long there is left to answer it. */
export interface OpenOffer {
  readonly offer: ProviderOffer;
  /** Milliseconds until the server's deadline; never negative. */
  readonly remainingMs: number;
  /** True when the deadline has passed, so the accept button is disabled. */
  readonly expired: boolean;
}

/**
 * How long is left on one offer.
 *
 * `expiresAt` is a timestamp the SERVER wrote (`offers.expires_at`, and the schema already enforces
 * `expires_at > created_at`), and the arithmetic is `Date.parse(expiresAt) - now`. A clock skew of a
 * few seconds is tolerable; an offer that expires in two seconds is treated as expired, because
 * pressing accept on it would be a request the server has already closed.
 */
export function openOffer(offer: ProviderOffer, now: number): OpenOffer {
  const deadline = Date.parse(offer.expiresAt);
  const remainingMs = Math.max(0, deadline - now);
  return { offer, remainingMs, expired: remainingMs <= 0 };
}

/**
 * The offers that still matter: answerable or waiting, and not expired.
 *
 * Both statuses are shown because both need the provider's attention: `OFFERED` asks for an answer,
 * `PROPOSED` is the "waiting for the customer" card that must stay until the customer chooses. An
 * `ACCEPTED` entry never comes back from the route, but the app builds one for the job screen, so the
 * filter is explicit rather than "everything the route returned".
 */
export function answerable(offers: readonly ProviderOffer[], now: number): readonly OpenOffer[] {
  return offers
    .filter((offer) => offer.status === "OFFERED" || offer.status === "PROPOSED")
    .map((offer) => openOffer(offer, now))
    .filter((entry) => !entry.expired);
}

/** A countdown as the screen shows it: `1:45`, and `0:00` never a negative number. */
export function countdownLabel(remainingMs: number): string {
  const totalSeconds = Math.max(0, Math.ceil(remainingMs / 1000));
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${String(minutes)}:${String(seconds).padStart(2, "0")}`;
}

/**
 * The nearest answerable offer, which is the one the big button answers.
 *
 * Nearest first is the server's own ordering (`ORDER BY o.distance_m NULLS LAST, o.rank`), so this
 * reads the first of that list rather than re-sorting: a client that re-sorted would be deciding who
 * gets dispatched, and dispatch is not the client's job (AGENTS.md §5).
 */
export function firstAnswerable(offers: readonly ProviderOffer[], now: number): OpenOffer | null {
  return answerable(offers, now)[0] ?? null;
}

/** The frozen price, for the screen. Read, never computed: the client never sends a price. */
export function offerPrice(offer: ProviderOffer): PriceSnapshot {
  return offer.price;
}

/**
 * True when a failed accept means the race was LOST, not that the app is broken.
 *
 * THE CONCURRENCY RULE (ADR-0015): exactly one provider wins an offer, and the winner is decided by
 * one transactional guarded UPDATE in the DATABASE. A lost race is a 409 whose code says so, and it
 * is NOT an error to retry — the job was never available to this provider. Anything else (no network,
 * a 500, a timeout) is the ordinary kind of failure, and the screen says so.
 */
export function isLostRace(error: unknown): boolean {
  // The client throws an ApiError whose code is under `problem`, not at the top level: reading
  // `error.code` here answered false for every real lost race (api/errors.ts has the whole story).
  return apiCode(error) === "offer_already_taken";
}
