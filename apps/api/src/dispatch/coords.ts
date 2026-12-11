/**
 * Coordinate rounding for what a provider may see BEFORE they hold the job.
 *
 * THE RULE (docs/SECURITY.md §5): an offer shows the pickup at the precision dispatch needs — three
 * decimals (~110 m) — because a provider deciding whether to accept does not need the customer's
 * doorway. The exact point is revealed only by the accept response and the held-job routes.
 */
import type { GeoPoint } from "@roadhelp/shared";

/** Decimals an unaccepted offer's coordinates carry. Three is the platform's idle precision. */
export const PRE_ACCEPT_DECIMALS = 3;

/** Round a point to `decimals`. Pure, so the route controllers and their tests share one rule. */
export function coarsen(point: GeoPoint, decimals: number = PRE_ACCEPT_DECIMALS): GeoPoint {
  const factor = 10 ** decimals;
  return {
    lat: Math.round(point.lat * factor) / factor,
    lng: Math.round(point.lng * factor) / factor,
  };
}
