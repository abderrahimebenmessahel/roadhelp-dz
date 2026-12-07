/**
 * The two reading screens' logic: what the month was worth, and where the next job is likely.
 *
 * Both are READS of the API's own numbers. Nothing here recomputes a total, and nothing here invents a
 * cell: the earnings total is the sum the server already returned (the same sum the server computed
 * from the frozen price snapshots, ADR-0010), and the waiting points are the cells the server
 * returned. The client's job is to SHOW them, formatted for the locale (AGENTS.md §8), and to be
 * honest about what an empty answer means.
 *
 * The month is the one thing this module derives, and it derives it the way `YYYY-MM` is spelled —
 * which is also the only form the API accepts. A month picked with a locale formatter would be
 * `11/2026` in French, which the route refuses with a 400.
 */

import type { ProviderEarnings, StagingSuggestions } from "@roadhelp/api-client";

/**
 * The month a provider is looking at, as `YYYY-MM`.
 *
 * UTC, deliberately: the API's earnings window is `[from, to)` in UTC (`monthWindow`), so a provider
 * whose phone is on a timezone east of UTC would otherwise be shown a different month than the server
 * summed. Reading the server's month from the server's clock is the only way the screen's total and
 * the total behind it agree.
 */
export function currentMonth(now: Date): string {
  return `${String(now.getUTCFullYear())}-${String(now.getUTCMonth() + 1).padStart(2, "0")}`;
}

/** The previous month, for the "back" action. */
export function previousMonth(month: string): string {
  const [year, number] = month.split("-").map(Number) as [number, number];
  const previous = number === 1 ? 12 : number - 1;
  const previousYear = number === 1 ? year - 1 : year;
  return `${String(previousYear)}-${String(previous).padStart(2, "0")}`;
}

/** Is this month later than that one? False for the same month, so the "next" button can disable. */
export function isLaterMonth(month: string, than: string): boolean {
  return month > than;
}

/**
 * Format a minor-unit amount in the locale.
 *
 * Locale-formatted per the constitution (§8): an Algerian provider reads what they earned in the
 * digits and separators their phone is set to. The currency comes with the amount from the API, so a
 * month that carried two currencies would show both rather than a total that quietly added them.
 */
export function formatMinorUnits(amountMinor: number, currency: string, locale: string): string {
  const value = new Intl.NumberFormat(locale === "ar" ? "ar-DZ" : "fr-DZ").format(
    amountMinor / 100,
  );
  return `${value} ${currency}`;
}

/** A duration, as the waiting-points screen would show it. Not used for money. */
export function formatDistance(meters: number, locale: string): string {
  const value = new Intl.NumberFormat(locale === "ar" ? "ar-DZ" : "fr-DZ").format(meters / 1000);
  return `${value} km`;
}

/** True when the month's history is empty, and the screen should say so rather than show a zero. */
export function isEmptyMonth(earnings: ProviderEarnings): boolean {
  return earnings.jobCount === 0;
}

/**
 * The waiting points, ranked as the server ranked them.
 *
 * Sorted here again only to be explicit that the client does not re-sort: the API orders by request
 * count descending (docs/API-DESIGN.md §4), and a client that re-sorted would be choosing which cell
 * a provider drives to first. The sort is a no-op on the server's own order and a guard against a
 * future change in that order being invisible.
 */
export function rankedCells(suggestions: StagingSuggestions): StagingSuggestions["cells"] {
  return [...suggestions.cells].sort((left, right) => right.requests - left.requests);
}
