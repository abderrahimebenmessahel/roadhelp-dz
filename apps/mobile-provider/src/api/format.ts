/**
 * Distances and durations, formatted the way a provider reads them on a roadside.
 *
 * WHY THIS IS NOT `metres / 1000` IN THE SCREEN: the offer card used to print `Math.round(m / 100) / 10`
 * and hard-coded a " km" suffix, so a pickup 400 m away read "0 km" and a 3 km job read "3 km" — a
 * number that is wrong at the only scale where the decision is made. The rule here is the one the
 * card needs:
 *
 *   - below 1 km, METRES ("450 m"), because "0.4 km" is not how anyone judges a walk;
 *   - from 1 km up, KM with exactly one decimal ("3.0 km", "12.5 km").
 *
 * Numbers are locale-formatted (AGENTS.md §8): Algerian Arabic and French both use the comma as the
 * decimal separator, and `Intl` is the authority rather than a hand-written string. The units stay
 * Latin ("m", "km", "min") because that is what the road signs and every maps app use.
 */

import type { Locale } from "@roadhelp/shared";

/** The `Intl` locale for the app's two languages. Both use Latin digits in Algeria. */
function intlLocale(locale: Locale): string {
  return locale === "ar" ? "ar-DZ" : "fr-DZ";
}

/**
 * A distance in metres, at the precision that matters at that scale.
 *
 * A non-finite or negative input is clamped to zero rather than rendering "NaN m": the API's distance
 * is nullable, and the CALLER decides to show "unknown" for null; this function only formats a number
 * it was actually given.
 */
export function formatDistance(meters: number, locale: Locale): string {
  const safe = Number.isFinite(meters) ? Math.max(0, meters) : 0;
  const rounded = Math.round(safe);
  if (rounded < 1000) {
    return `${new Intl.NumberFormat(intlLocale(locale), { maximumFractionDigits: 0 }).format(rounded)} m`;
  }
  return `${new Intl.NumberFormat(intlLocale(locale), {
    minimumFractionDigits: 1,
    maximumFractionDigits: 1,
  }).format(safe / 1000)} km`;
}

/**
 * An ETA in seconds as whole minutes.
 *
 * Rounded, not floored: 89 seconds is "1 min" to a driver, and flooring would say "1 min" for 119
 * seconds too. A zero or negative value stays "0 min" — the server said zero, and inventing a minimum
 * would be a number the platform made up.
 */
export function formatEta(seconds: number, locale: Locale): string {
  const safe = Number.isFinite(seconds) ? Math.max(0, seconds) : 0;
  const minutes = Math.round(safe / 60);
  return `${new Intl.NumberFormat(intlLocale(locale), { maximumFractionDigits: 0 }).format(minutes)} min`;
}
