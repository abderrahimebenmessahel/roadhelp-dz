/**
 * The navigation hand-off.
 *
 * WHY A HAND-OFF AND NOT A NAVIGATION IMPLEMENTATION: the platform's job is to put the provider on
 * the right road, not to become a maps app. The provider already has a maps app with traffic and their
 * own saved places, and a second routing engine would be a second thing to keep correct (ADR-0008).
 *
 * WHY `canOpenURL` IS NOT USED ANY MORE: on Android 11+ (API 30), package visibility hides other apps
 * unless the manifest declares them in `<queries>`. `Linking.canOpenURL("google.navigation:…")`
 * therefore answers FALSE on a perfectly good phone with Google Maps installed, and the old button did
 * nothing at all — no error, no message, just a dead tap. The https URL needs no `<queries>` entry:
 * the OS resolves it through the browser (or the app that claims the link), and `Linking.openURL`
 * rejects only when nothing could open it. So the order is:
 *
 *   1. `https://www.google.com/maps/dir/?api=1&destination=<lat>,<lng>&travelmode=driving` — works on
 *      every device with a browser, starts driving directions, and needs no native permission.
 *   2. `geo:<lat>,<lng>?q=<lat>,<lng>` — the platform URI any maps app may register, for a phone with
 *      no browser (or a maps app that owns `geo:`).
 *   3. Neither opened: the CALLER shows a visible message. A dead button is worse than a number.
 *
 * Each URL carries the coordinates and NOTHING else — no request id, no customer name, no price —
 * because it lands in another app's history and a transit log (docs/SECURITY.md §3-I).
 */

/** A point to navigate to. */
export interface NavigateTarget {
  readonly lat: number;
  readonly lng: number;
}

/** The shape `Linking` satisfies; an interface, so a test can hand in a mock without React Native. */
export interface NavigationOpener {
  openURL(url: string): Promise<unknown>;
}

/** What happened, which decides whether the screen shows its "no navigation app" message. */
export type NavigationOutcome = "opened" | "failed";

/**
 * The universal Google Maps directions link.
 *
 * `api=1` is the documented URL scheme; `travelmode=driving` is what a tow truck needs. This is a web
 * URL, not the `google.navigation:` scheme, so it is reachable on Android 11+ without a `<queries>`
 * declaration (the reason the old button was dead).
 */
export function googleMapsDirectionsUrl(target: NavigateTarget): string {
  return `https://www.google.com/maps/dir/?api=1&destination=${pair(target)}&travelmode=driving`;
}

/** The cross-platform geo URI: any registered maps app answers it, on both platforms. */
export function geoUrl(target: NavigateTarget): string {
  return `geo:${pair(target)}?q=${pair(target)}`;
}

/** A plain coordinate pair, for a provider to read aloud when no maps app will open. */
export function coordinateLabel(target: NavigateTarget): string {
  return `${target.lat.toFixed(5)}, ${target.lng.toFixed(5)}`;
}

/**
 * Open the OS's navigation, https first and `geo:` second.
 *
 * Deliberately no `canOpenURL`: see the file comment. The first URL that actually OPENS wins; both
 * failures produce "failed" so the caller can show the message. The errors are swallowed on purpose —
 * they are the expected answer on a device with no maps app, not an exception to report.
 */
export async function openNavigation(
  target: NavigateTarget,
  opener: NavigationOpener,
): Promise<NavigationOutcome> {
  try {
    await opener.openURL(googleMapsDirectionsUrl(target));
    return "opened";
  } catch {
    // Fall through to the platform URI.
  }
  try {
    await opener.openURL(geoUrl(target));
    return "opened";
  } catch {
    return "failed";
  }
}

/**
 * The coordinate pair the URLs carry: NO space, because a URL is not prose.
 *
 * Five decimals is ~1 m — the precision the platform keeps a holding provider's position at. A phone
 * GPS with six would be false precision; four would send a provider to the wrong side of a roundabout.
 */
function pair(target: NavigateTarget): string {
  return `${target.lat.toFixed(5)},${target.lng.toFixed(5)}`;
}
