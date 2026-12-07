/**
 * The navigation hand-off.
 *
 * WHY A HAND-OFF AND NOT A NAVIGATION IMPLEMENTATION: the platform's job is to put the provider on
 * the right road, not to become a maps app. Algiers's addressing is not in any open dataset, the
 * provider already has a maps app with traffic and their own saved places, and a second routing
 * engine would be a second thing to keep correct (ADR-0008: integrations behind a port, no
 * reimplementation of a solved problem).
 *
 * The hand-off is a URL the OS opens. Three of them, in the order a provider would reach for:
 * the native scheme on Android (`google.navigation:`), the universal `geo:` URI that any Android or
 * iOS maps app registers, and a coordinate pair pasted into whatever search the app opens with. Each
 * carries the pickup's coordinates, and NOTHING else — no request id, no customer name — because the
 * URL lands in another app's history and a transit log (docs/SECURITY.md §3-I).
 *
 * WHAT IS NOT VERIFIED HERE: whether a device actually resolves these URLs. This environment has no
 * phone or emulator (docs/KNOWN-LIMITS.md), so what is proven is the shape of what would be opened.
 */

/** A point to navigate to. */
export interface NavigateTarget {
  readonly lat: number;
  readonly lng: number;
  /** A human label for the destination, shown in the app's own list; never sent in the URL. */
  readonly label?: string;
}

/** The native Android navigation intent, which starts turn-by-turn with no prompt. */
export function androidNavigationUrl(target: NavigateTarget): string {
  return `google.navigation:q=${pair(target)}`;
}

/** The cross-platform geo URI: any registered maps app answers it, on both platforms. */
export function geoUrl(target: NavigateTarget): string {
  return `geo:${pair(target)}?q=${pair(target)}`;
}

/** A plain coordinate pair, for pasting into a maps app's search box. */
export function coordinateLabel(target: NavigateTarget): string {
  return `${target.lat.toFixed(5)}, ${target.lng.toFixed(5)}`;
}

/**
 * The coordinate pair the URLs carry: NO space, because a URL is not prose.
 */
function pair(target: NavigateTarget): string {
  return `${target.lat.toFixed(5)},${target.lng.toFixed(5)}`;
}
