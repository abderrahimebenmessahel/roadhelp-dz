/**
 * The app's routes, without a router library.
 *
 * WHY hand-rolled rather than `react-router`: the app has exactly TWO routes — the flow at `/` and
 * the public trip page at `/trips/:token` — and the second is the one a recipient arrives on from an
 * SMS. Pulling in a routing library for two paths would add a dependency to a bundle whose first
 * paint matters to a driver on 3G, and it would add a redirect lifecycle the trip page must not have
 * (a recipient who lands on `/trips/{token}` and gets bounced to `/` has been told their link is
 * broken when it is not).
 *
 * The path is read from the address bar, not from in-app state: the link the API mints is
 * `${CUSTOMER_APP_URL}/trips/{token}`, so a cold start on that URL must render the trip page with no
 * navigation first. `pushState` keeps the back button honest when the app itself moves.
 */

import { useEffect, useState } from "react";

/** What the app is showing. Exactly one of these at a time. */
export type Route = { readonly kind: "flow" } | { readonly kind: "trip"; readonly token: string };

/** Read the route the address bar describes. */
function readRoute(): Route {
  // One pattern, deliberately WITHOUT the token's own charset check: a malformed token routes to the
  // trip page too, so the recipient gets its "this link is not valid" sentence rather than being
  // dropped into the request flow. Someone following a shared link is never a person asking to
  // request help, and a URL that failed a client-side regex is still a link a person opened.
  const match = /^\/trips\/([^/]+)\/?$/.exec(window.location.pathname);
  const token = match?.[1];
  if (token !== undefined && token.length > 0) return { kind: "trip", token };
  return { kind: "flow" };
}

/** The current route, which follows the address bar. */
export function useRoute(): Route {
  const [route, setRoute] = useState<Route>(readRoute);

  useEffect(() => {
    // `popstate` is what a back button fires. There is no in-app navigation to mirror: the flow has
    // no URLs of its own, and the trip page's token is fixed by the link. A `pushState` helper with
    // no caller was removed rather than left as an unused export.
    const onPop = (): void => {
      setRoute(readRoute());
    };
    window.addEventListener("popstate", onPop);
    return () => {
      window.removeEventListener("popstate", onPop);
    };
  }, []);

  return route;
}
