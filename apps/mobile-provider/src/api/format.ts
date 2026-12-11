/**
 * The one place a number becomes words, for both languages.
 *
 * THE RULES (from the owner's real phone):
 *
 *   Arabic   "4 د"     "3,1 كم"     "2 184 دج"
 *   French   "4 min"   "3,1 km"     "2 184 DA"
 *
 * Which is: Latin digits (Algeria uses them), a COMMA decimal separator, a plain SPACE between
 * thousands, the unit after the number with a non-breaking space, and the currency as the local
 * abbreviation. What it replaces:
 *
 *  - `Intl.NumberFormat("fr-DZ")` produced "2.184,3" — dot grouping and a decimal in a price whose
 *    minor unit nobody uses;
 *  - the old distance formatter printed "0 km" for 450 m;
 *  - distances and durations were Latin-only, so an Arabic screen said "3,1 km" and "7 min".
 *
 * Grouping is done by hand rather than by `Intl` because the two locales disagree about separators
 * and this app wants ONE look on both. Prices are whole dinars: `totalMinor` is a frozen snapshot in
 * centimes, and centimes are not a thing anyone hands over at a roadside.
 */

import type { Locale } from "@roadhelp/shared";

/** U+00A0 keeps "2 184" from wrapping between the digits and the unit. */
const NBSP = "\u00A0";

/** Group an integer with plain spaces: 2184 → "2 184". */
function group(integer: number): string {
  return String(Math.abs(Math.trunc(integer))).replace(/\B(?=(\d{3})+(?!\d))/g, " ");
}

/** One decimal, comma separator, integer part grouped: 3040 → "3,0". */
function decimalOne(value: number): string {
  const rounded = Math.round(value * 10) / 10;
  const [integer, fraction] = rounded.toFixed(1).split(".");
  return `${group(Number(integer))},${fraction ?? "0"}`;
}

/** The local currency label. An unknown currency keeps its ISO code rather than guessing. */
function currencyLabel(currency: string, locale: Locale): string {
  if (currency === "DZD") return locale === "ar" ? "دج" : "DA";
  return currency;
}

/** A price in minor units, as a provider reads money: whole dinars, grouped, local label. */
export function formatMoney(amountMinor: number, currency: string, locale: Locale): string {
  const safe = Number.isFinite(amountMinor) ? amountMinor : 0;
  const dinars = Math.round(Math.abs(safe) / 100);
  const sign = safe < 0 ? "-" : "";
  return `${sign}${group(dinars)}${NBSP}${currencyLabel(currency, locale)}`;
}

/**
 * A distance: metres below 1 km, kilometres with one decimal above.
 *
 * `null` is the caller's business (it shows "unknown"); this function only formats a number.
 */
export function formatDistance(meters: number, locale: Locale): string {
  const safe = Number.isFinite(meters) ? Math.max(0, meters) : 0;
  const rounded = Math.round(safe);
  if (rounded < 1000) {
    return `${group(rounded)}${NBSP}${locale === "ar" ? "م" : "m"}`;
  }
  return `${decimalOne(safe / 1000)}${NBSP}${locale === "ar" ? "كم" : "km"}`;
}

/** An ETA in seconds as whole minutes: 89 s → "1 min", 420 s → "7 min". */
export function formatEta(seconds: number, locale: Locale): string {
  const safe = Number.isFinite(seconds) ? Math.max(0, seconds) : 0;
  const minutes = Math.round(safe / 60);
  return `${group(minutes)}${NBSP}${locale === "ar" ? "د" : "min"}`;
}

/**
 * A rate the API returns as a fraction (0.8571), or null below the sample floor.
 *
 * NULL IS "—", NOT "0 %". A provider with four offers has no acceptance rate, and showing zero would
 * be a claim the data cannot support. The API documents the window and the floor.
 */
export function formatPercent(rate: number | null, locale: Locale): string {
  if (rate === null || !Number.isFinite(rate)) return "—";
  const clamped = Math.max(0, Math.min(1, rate));
  return `${group(Math.round(clamped * 100))}${NBSP}${locale === "ar" ? "٪" : "%"}`;
}
