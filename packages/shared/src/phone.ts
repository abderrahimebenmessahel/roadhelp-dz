/**
 * Algerian phone-number handling.
 *
 * The phone number is the user's identity (ADR-0007), so normalisation must be exact and must reject
 * everything it cannot prove. Accepts the forms people actually type:
 *
 *   0555123456            0XX XX XX XX XX     +213555123456
 *   +213 555 12 34 56     00213555123456     (213) 555123456
 *
 * Mobile numbers are 9 digits after the trunk prefix (5xx / 6xx / 7xx). Landlines are 8 digits
 * after the trunk prefix (2xx Algiers, 3xx Constantine, 4xx Oran).
 */

import { InvalidPhoneError } from "./errors.js";

const ALGERIA_DIAL_CODE = "213";

/**
 * Normalise to E.164 (`+213XXXXXXXXX`). Returns `null` for anything that is not a valid Algerian
 * number — never a "best guess".
 */
export function normalizeAlgerianPhone(raw: string): string | null {
  if (typeof raw !== "string") return null;

  const trimmed = raw.trim();
  if (trimmed.length === 0) return null;

  // Extract the digits, keeping a leading '+' if present.
  let hasPlus = false;
  let digits = "";
  for (const ch of trimmed) {
    if (ch === "+" && digits.length === 0) {
      hasPlus = true;
      continue;
    }
    if (ch >= "0" && ch <= "9") digits += ch;
  }

  if (digits.length === 0) return null;

  // 00 213 ... (international prefix written with a double zero)
  if (digits.startsWith("00")) digits = digits.slice(2);

  // Country code present, with or without an explicit '+'.
  const withDialCode = hasPlus || digits.startsWith(ALGERIA_DIAL_CODE);
  if (withDialCode && digits.startsWith(ALGERIA_DIAL_CODE)) {
    digits = digits.slice(ALGERIA_DIAL_CODE.length);
  } else if (hasPlus) {
    // A '+' but not Algeria: we only handle Algerian numbers.
    return null;
  }

  // National trunk prefix '0'.
  if (digits.startsWith("0")) digits = digits.slice(1);

  const firstDigit = digits.charAt(0);
  if (digits.length === 9 && "567".includes(firstDigit)) return `+${ALGERIA_DIAL_CODE}${digits}`; // mobile
  if (digits.length === 8 && "234".includes(firstDigit)) return `+${ALGERIA_DIAL_CODE}${digits}`; // landline
  return null;
}

/** Like {@link normalizeAlgerianPhone} but throws on an invalid number. */
export function parseAlgerianPhone(raw: string): string {
  const normalized = normalizeAlgerianPhone(raw);
  if (normalized === null) {
    throw new InvalidPhoneError(raw);
  }
  return normalized;
}

/** True for a mobile line (5xx/6xx/7xx) — the lines that can receive SMS in practice. */
export function isMobileNumber(e164: string): boolean {
  const digits = e164.replace(/\D/g, "");
  if (!digits.startsWith(ALGERIA_DIAL_CODE)) return false;
  const rest = digits.slice(ALGERIA_DIAL_CODE.length);
  return rest.length === 9 && "567".includes(rest.charAt(0));
}

/** Human-friendly display: `+213 555 12 34 56` (grouping depends on mobile vs landline). */
export function formatAlgerianPhone(e164: string): string {
  const digits = e164.replace(/\D/g, "");
  const rest = digits.startsWith(ALGERIA_DIAL_CODE) ? digits.slice(ALGERIA_DIAL_CODE.length) : "";
  if (rest.length !== 9 && rest.length !== 8) return e164;
  const groups = rest.length === 9 ? [3, 2, 2, 2] : [2, 2, 2, 2];
  const parts: string[] = [];
  let cursor = 0;
  for (const size of groups) {
    parts.push(rest.slice(cursor, cursor + size));
    cursor += size;
  }
  return `+${ALGERIA_DIAL_CODE} ${parts.join(" ")}`;
}

/** `tel:` href — usable by the PWA and by the provider app's call button. */
export function toTelHref(e164: string): string {
  return `tel:${e164}`;
}

/**
 * Mask a phone number for display to the other party.
 *
 * Only the operator prefix and the last two digits survive: the previous mask kept seven of the nine
 * national digits, which is about a hundred candidates for a number and effectively a disclosure
 * when the operator prefixes are known (Phase 5 security audit, LOW). Two plus two identifies a
 * caller beside a name without enabling reconstruction.
 */
export function maskPhoneNumber(e164: string): string {
  const digits = e164.replace(/\D/g, "");
  const rest = digits.startsWith(ALGERIA_DIAL_CODE) ? digits.slice(ALGERIA_DIAL_CODE.length) : "";
  if (rest.length === 9) return `+${ALGERIA_DIAL_CODE} ${rest.slice(0, 2)} … ${rest.slice(7)}`;
  if (rest.length === 8) return `+${ALGERIA_DIAL_CODE} ${rest.slice(0, 2)} … ${rest.slice(6)}`;
  return `+${ALGERIA_DIAL_CODE} …`;
}
