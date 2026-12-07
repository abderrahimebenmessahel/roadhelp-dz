/**
 * Unit tests for the session store (KL-37).
 *
 * WHAT THESE GUARD is the decision the app made about credentials in a browser, and each assertion
 * here is one of its three legs:
 *
 *  1. the ACCESS token is never written to any storage — asserted by spying on `setItem` and
 *     refusing every key it is called with, so a regression fails rather than shipping;
 *  2. the REFRESH token lives in `sessionStorage` (tab-scoped) and NOT in `localStorage` (permanent
 *     on a shared device), asserted by checking which store received it;
 *  3. a refused refresh SIGNS OUT, and a successful one rotates the stored token — the single-flight
 *     is asserted too, because two callers sharing one refresh token revoke each other (the server
 *     rotates it on every use, ADR-0007).
 *
 * `fetch` is stubbed: this is the app's contract with its own API, and a test that needed the network
 * would be an integration test wearing a unit test's clothes.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  accessToken,
  apiRequest,
  currentSession,
  needsRefresh,
  onSessionChange,
  refreshSession,
  requestCode,
  restoreSession,
  signOut,
  verifyCode,
} from "./session.js";
import { readTripLive } from "./client.js";

/** A minted pair, exactly as `POST /auth/otp/verify` answers. */
function tokens(overrides: { accessToken?: string; refreshToken?: string } = {}) {
  return {
    accessToken: overrides.accessToken ?? "access-1",
    refreshToken: overrides.refreshToken ?? "refresh-1",
    expiresIn: 900,
    user: {
      id: "u-1",
      phoneMasked: "+213•••• ••12",
      role: "CUSTOMER",
      locale: "ar",
      consentGiven: true,
    },
  };
}

/** The last request a stubbed fetch received, so headers can be asserted. */
let lastRequest: { url: string; headers: Headers } | null = null;

function stubFetch(answer: () => Response): void {
  vi.stubGlobal(
    "fetch",
    vi.fn((input: unknown, init?: RequestInit) => {
      lastRequest = {
        url: String(input),
        headers: new Headers(init?.headers),
      };
      return Promise.resolve(answer());
    }),
  );
}

function jsonResponse(body: unknown, ok = true, status = 200): Response {
  return {
    ok,
    status,
    json: () => Promise.resolve(body),
  } as unknown as Response;
}

/**
 * A Web Storage implementation the suite OWNS.
 *
 * The tests assert what is and is not written to each store, so the store cannot be whatever the
 * runner happens to provide: under Node 26's jsdom environment `window.localStorage` is absent (the
 * Node global exposes `sessionStorage` but not `localStorage`), which turned every assertion here
 * into "the property is undefined". Installing a known implementation makes the assertions mean what
 * they say — the app writes to THIS object, or it does not.
 */
function memoryStorage(): Storage {
  const values = new Map<string, string>();
  return {
    get length(): number {
      return values.size;
    },
    clear: () => {
      values.clear();
    },
    getItem: (key: string) => values.get(key) ?? null,
    key: (index: number) => [...values.keys()][index] ?? null,
    removeItem: (key: string) => {
      values.delete(key);
    },
    setItem: (key: string, value: string) => {
      values.set(key, value);
    },
  };
}

let local: Storage;
let session: Storage;

/** Point `window` — whatever it is — at the two stores the app is about to use. */
function installStores(): void {
  local = memoryStorage();
  session = memoryStorage();
  vi.stubGlobal("localStorage", local);
  vi.stubGlobal("sessionStorage", session);
  Object.defineProperty(window, "localStorage", { value: local, configurable: true });
  Object.defineProperty(window, "sessionStorage", { value: session, configurable: true });
}

beforeEach(() => {
  installStores();
  lastRequest = null;
});

afterEach(() => {
  // The store is module state: a sign-out between tests is what keeps one suite's session from
  // leaking into the next one's assertion.
  void signOut();
  vi.unstubAllGlobals();
});

describe("the session store", () => {
  it("keeps the access token in memory and writes it NOWHERE", async () => {
    const writeLocal = vi.spyOn(local, "setItem");
    const writeSession = vi.spyOn(session, "setItem");
    stubFetch(() => jsonResponse(tokens()));

    await verifyCode("+213555000000", "123456");

    expect(accessToken()).toBe("access-1");
    // The access token is written to NO storage at all: a regression that started persisting it
    // fails on the first assertion, whichever store it chose.
    expect(writeLocal).not.toHaveBeenCalled();
    // The one write there is, is the REFRESH token, to the tab-scoped store.
    expect(writeSession).toHaveBeenCalledTimes(1);
    expect(writeSession).toHaveBeenCalledWith("roadhelp.refreshToken", "refresh-1");
  });

  it("keeps the refresh token in sessionStorage, never in localStorage", async () => {
    stubFetch(() => jsonResponse(tokens()));
    await verifyCode("+213555000000", "123456");

    expect(window.sessionStorage.getItem("roadhelp.refreshToken")).toBe("refresh-1");
    // KL-37's whole point: localStorage outlives the tab, so a token there outlives the visit and
    // survives on a shared device until someone clears the browser.
    expect(window.localStorage.length).toBe(0);
  });

  it("announces a session change to the React tree", async () => {
    stubFetch(() => jsonResponse(tokens()));
    const seen: (string | null)[] = [];
    const unsubscribe = onSessionChange((session) => {
      seen.push(session?.accessToken ?? null);
    });

    await verifyCode("+213555000000", "123456");
    await signOut();

    expect(seen).toEqual(["access-1", null]);
    unsubscribe();
  });

  it("restores a session from the tab's refresh token on boot", async () => {
    // A reload must not sign a driver out mid-request: the tab still holds the refresh token, so the
    // app exchanges it before deciding anything.
    window.sessionStorage.setItem("roadhelp.refreshToken", "refresh-1");
    stubFetch(() => jsonResponse(tokens({ accessToken: "access-2", refreshToken: "refresh-2" })));

    const restored = await restoreSession();

    expect(restored?.accessToken).toBe("access-2");
    // Rotated, as the server does on every use: the stored one is the NEW one, so the old copy that
    // may have been read by something else is dead the moment it is used.
    expect(window.sessionStorage.getItem("roadhelp.refreshToken")).toBe("refresh-2");
    expect(lastRequest?.url).toContain("/auth/refresh");
  });

  it("shares ONE refresh between concurrent callers, because each use rotates the token", async () => {
    window.sessionStorage.setItem("roadhelp.refreshToken", "refresh-1");
    const fetchMock = vi.fn(() => Promise.resolve(jsonResponse(tokens())));
    vi.stubGlobal("fetch", fetchMock);

    const [first, second] = await Promise.all([refreshSession(), refreshSession()]);

    expect(first?.accessToken).toBe("access-1");
    expect(second?.accessToken).toBe("access-1");
    // TWO callers, ONE rotation. A second request here would spend the token twice and the server
    // would revoke the family.
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("signs out when the server refuses the refresh", async () => {
    // A revoked family, an expired token, or an account suspended while the tab sat open: all three
    // mean the session is over, and the app must stop asking rather than retry forever.
    window.sessionStorage.setItem("roadhelp.refreshToken", "refresh-1");
    stubFetch(() => jsonResponse({ code: "invalid_refresh" }, false, 401));

    const refreshed = await refreshSession();

    expect(refreshed).toBeNull();
    expect(accessToken()).toBeNull();
    expect(currentSession()).toBeNull();
    expect(window.sessionStorage.getItem("roadhelp.refreshToken")).toBeNull();
  });

  it("sends no authorization header for a public route, and one for a private one", async () => {
    stubFetch(() => jsonResponse({ status: "SEARCHING" }));

    // The public trip page: a recipient never signed in, so there is nothing to send.
    await apiRequest("/trips/" + "a".repeat(32) + "/live");
    expect(lastRequest?.headers.has("authorization")).toBe(false);

    // Now a real sign-in, and the same helper carries the session's token.
    stubFetch(() => jsonResponse(tokens()));
    await verifyCode("+213555000000", "123456");

    // A SIGNED-IN tab must still send nothing on the public route. This calls the SAME function the
    // trip page calls (`readTripLive`), not the authenticated wrapper: the likely regression is a
    // page that starts going through `apiRequest` for convenience and quietly attaches the customer's
    // bearer token to a link's read.
    stubFetch(() => jsonResponse({ status: "SEARCHING" }));
    await readTripLive("a".repeat(32));
    expect(lastRequest?.headers.has("authorization")).toBe(false);

    await apiRequest("/requests");
    expect(lastRequest?.headers.get("authorization")).toBe("Bearer access-1");
  });

  it("refreshes ONCE and retries a request the expired token was refused for", async () => {
    // An access token is short-lived (ADR-0007), so a request sent an hour after sign-in would
    // otherwise fail for a reason the caller cannot act on.
    stubFetch(() => jsonResponse(tokens()));
    await verifyCode("+213555000000", "123456");

    const urls: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn((input: unknown, init?: RequestInit) => {
        urls.push(String(input));
        lastRequest = { url: String(input), headers: new Headers(init?.headers) };
        // The auth routes keep succeeding (the session's own token is still valid for them); the
        // business route is refused once, then answered on the retry.
        if (String(input).includes("/auth/")) return Promise.resolve(jsonResponse(tokens()));
        return Promise.resolve(
          urls.filter((url) => url.includes("/requests")).length === 1
            ? jsonResponse({ code: "unauthenticated" }, false, 401)
            : jsonResponse({}),
        );
      }),
    );

    const response = await apiRequest("/requests");

    expect(response.ok).toBe(true);
    // The refused request, ONE refresh, and the retry. A second refresh would spend the token a
    // second time, and the server would revoke the family.
    expect(urls.filter((url) => url.includes("/auth/refresh"))).toHaveLength(1);
    expect(urls.filter((url) => url.includes("/requests"))).toHaveLength(2);
    expect(lastRequest?.headers.get("authorization")).toBe("Bearer access-1");
  });

  it("does not retry a 401 when there is no session to refresh", async () => {
    // A public route that answers 401 must stay a 401: without a session there is nothing to
    // exchange, and looping would turn an honest answer into a timeout.
    stubFetch(() => jsonResponse({ code: "unauthenticated" }, false, 401));

    const response = await apiRequest("/trips/" + "a".repeat(32) + "/live");

    expect(response.status).toBe(401);
    expect(currentSession()).toBeNull();
  });

  it("asks for a code without telling the caller whether the account exists", async () => {
    // The route answers the same for a known number and an unknown one (an enumeration oracle is a
    // privacy bug), so the client's own answer is the same shape either way: "asked", not "found".
    stubFetch(() => jsonResponse({ sent: true }));
    expect(await requestCode("+213555000000")).toBe(true);

    stubFetch(() => jsonResponse({ code: "rate_limited" }, false, 429));
    expect(await requestCode("+213555000000")).toBe(false);
  });

  it("tells the caller to refresh a token that is about to expire, not one that is still valid", async () => {
    // The clock is pinned so the assertion can FAIL: a needsRefresh() that always answered false
    // would pass the "fresh token" half alone, and a token that is never refreshed is a request that
    // fails an hour in. The 15-second grace is the app's own (session.ts): a token that expires in
    // one second is not a valid token.
    vi.useFakeTimers();
    try {
      const start = new Date("2026-12-07T10:00:00Z");
      vi.setSystemTime(start);
      stubFetch(() => jsonResponse(tokens()));
      await verifyCode("+213555000000", "123456");

      expect(needsRefresh()).toBe(false);

      // Ten minutes in: still valid, still no refresh.
      vi.setSystemTime(new Date(start.getTime() + 10 * 60 * 1000));
      expect(needsRefresh()).toBe(false);

      // 14m50s in — inside the 15-second grace window, so the token is ALREADY treated as stale.
      vi.setSystemTime(new Date(start.getTime() + 890 * 1000));
      expect(needsRefresh()).toBe(true);
    } finally {
      vi.useRealTimers();
      await signOut();
    }
  });

  it("signs out through the API, then drops the local session even if the call fails", async () => {
    stubFetch(() => jsonResponse({ accessToken: "a", refreshToken: "r" }));
    await verifyCode("+213555000000", "123456");

    // The revocation call throws (no network): the local drop must still happen, or the app keeps a
    // session the server has already revoked.
    vi.stubGlobal(
      "fetch",
      vi.fn(() => Promise.reject(new Error("offline"))),
    );
    await signOut();

    expect(currentSession()).toBeNull();
    expect(window.sessionStorage.getItem("roadhelp.refreshToken")).toBeNull();
  });
});
