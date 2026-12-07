/**
 * The provider app's session, against a keyboard that refuses nothing and a keystore that refuses to
 * be written.
 *
 * WHAT THESE GUARD is the decision a phone app can make that a browser cannot: the token pair goes
 * into the DEVICE'S KEYSTORE rather than into storage any script can read. Three legs, each asserted:
 *
 *  1. the pair is written to the keystore and read back from it, and ONLY it;
 *  2. a refused refresh SIGNS OUT (the token family was revoked — a suspended account must not look
 *     like an offline blip);
 *  3. concurrent refreshes share ONE flight, because each use rotates the token and two uses would
 *     revoke each other's family.
 *
 * `fetch` is stubbed, and `expo-secure-store` is replaced at the module boundary through vitest's own
 * mocking — the app's seam, not the native module. What is NOT verified here is whether a real
 * device's Keychain holds a value (no phone, no emulator — docs/KNOWN-LIMITS.md).
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type * as SessionModule from "./session";

/** The keystore's behaviour the tests drive, and the calls it received. */
const keystore = {
  values: new Map<string, string>(),
  writes: [] as string[],
  reads: [] as string[],
  deletes: [] as string[],
  /** When set, every write throws — the locked keystore. */
  failWrites: false,
};

vi.mock("expo-secure-store", () => ({
  getItemAsync: (key: string) => {
    keystore.reads.push(key);
    return Promise.resolve(keystore.values.get(key) ?? null);
  },
  setItemAsync: (key: string, value: string) => {
    if (keystore.failWrites) return Promise.reject(new Error("keystore is locked"));
    keystore.writes.push(key);
    keystore.values.set(key, value);
    return Promise.resolve();
  },
  deleteItemAsync: (key: string) => {
    keystore.deletes.push(key);
    keystore.values.delete(key);
    return Promise.resolve();
  },
}));

/** The calls the API client made, in order. */
const apiCalls: { url: string; authorize: string | null }[] = [];

function stubApi(answer: (path: string) => { status: number; body: unknown }): void {
  vi.stubGlobal(
    "fetch",
    vi.fn((input: unknown, init?: RequestInit) => {
      const url = String(input);
      const headers = new Headers(init?.headers);
      apiCalls.push({ url, authorize: headers.get("authorization") });
      const { status, body } = answer(new URL(url).pathname.replace(/^\/v1/, ""));
      return Promise.resolve({
        ok: status < 400,
        status,
        json: () => Promise.resolve(body),
        text: () => Promise.resolve(JSON.stringify(body)),
      } as unknown as Response);
    }),
  );
}

const TOKENS = {
  accessToken: "access-1",
  refreshToken: "refresh-1",
  expiresIn: 900,
  user: {
    id: "u-1",
    phoneMasked: "+213•••• ••12",
    role: "PROVIDER",
    locale: "ar",
    consentGiven: true,
  },
};

/** Read the module fresh, so the module state does not leak between tests. */
async function session(): Promise<typeof SessionModule> {
  vi.resetModules();
  return import("./session");
}

beforeEach(() => {
  keystore.values.clear();
  keystore.writes.length = 0;
  keystore.reads.length = 0;
  keystore.deletes.length = 0;
  keystore.failWrites = false;
  apiCalls.length = 0;
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("the provider session", () => {
  it("writes the token pair to the keystore and reads it back from there", async () => {
    stubApi(() => ({ status: 200, body: TOKENS }));
    const store = await session();

    const opened = await store.verifyCode("+213555000000", "123456");

    expect(opened.user.phoneMasked).toBe("+213•••• ••12");
    expect(store.accessToken()).toBe("access-1");
    // One key, and it holds the pair: two keys would be two places to look for one session.
    expect(keystore.writes).toEqual(["roadhelp.provider.credentials"]);
    const stored = JSON.parse(keystore.values.get("roadhelp.provider.credentials") ?? "{}") as {
      accessToken: string;
      refreshToken: string;
    };
    expect(stored.accessToken).toBe("access-1");
    expect(stored.refreshToken).toBe("refresh-1");
  });

  it("restores a session from the keystore on a cold start", async () => {
    // A provider who closed the app mid-job does not sign in again: the keystore still holds the
    // pair, and an unexpired access token needs no exchange at all.
    keystore.values.set(
      "roadhelp.provider.credentials",
      JSON.stringify({ ...TOKENS, expiresAt: Date.now() + 600_000 }),
    );
    stubApi(() => ({ status: 200, body: TOKENS }));
    const store = await session();

    const restored = await store.restoreSession();

    expect(restored?.user.phoneMasked).toBe("+213•••• ••12");
    expect(store.accessToken()).toBe("access-1");
    // No network call: the token is still good, so asking the API for a new one would be a request
    // for nothing.
    expect(apiCalls).toHaveLength(0);
  });

  it("exchanges the refresh token when the access token has expired", async () => {
    keystore.values.set(
      "roadhelp.provider.credentials",
      JSON.stringify({ ...TOKENS, expiresAt: Date.now() - 1 }),
    );
    stubApi(() => ({
      status: 200,
      body: { ...TOKENS, accessToken: "access-2", refreshToken: "refresh-2" },
    }));
    const store = await session();

    const restored = await store.restoreSession();

    expect(restored?.user.role).toBe("PROVIDER");
    expect(store.accessToken()).toBe("access-2");
    // Rotated in the keystore too: the old copy is dead the moment the server honoured it.
    const stored = JSON.parse(keystore.values.get("roadhelp.provider.credentials") ?? "{}") as {
      refreshToken: string;
    };
    expect(stored.refreshToken).toBe("refresh-2");
  });

  it("signs out when the server refuses the refresh", async () => {
    // A revoked family, an expired token, or an account suspended while the app sat closed: all three
    // mean the session is over, and the app must stop asking rather than retry forever.
    keystore.values.set(
      "roadhelp.provider.credentials",
      JSON.stringify({ ...TOKENS, expiresAt: Date.now() - 1 }),
    );
    stubApi(() => ({ status: 401, body: { code: "invalid_refresh" } }));
    const store = await session();

    expect(await store.restoreSession()).toBeNull();
    expect(store.accessToken()).toBeNull();
    expect(keystore.values.has("roadhelp.provider.credentials")).toBe(false);
  });

  it("shares ONE refresh between concurrent callers, because each use rotates the token", async () => {
    stubApi(() => ({ status: 200, body: TOKENS }));
    const store = await session();
    await store.verifyCode("+213555000000", "123456");
    apiCalls.length = 0;

    // Two callers AFTER a session exists — which is the case that matters: two screens re-rendering
    // at once, or a 401 while a background flush is already refreshing. Before a session there is no
    // token to present, because the keystore read comes first.
    const [first, second] = await Promise.all([store.refreshSession(), store.refreshSession()]);

    expect(first?.user.role).toBe("PROVIDER");
    expect(second?.user.role).toBe("PROVIDER");
    // TWO callers, ONE rotation. A second request here would spend the token twice and the server
    // would revoke the family.
    expect(apiCalls.filter((call) => call.url.includes("/auth/refresh"))).toHaveLength(1);
  });

  it("keeps the session when the keystore refuses to be written", async () => {
    // A locked keystore costs the session at the next cold start, not this one: the in-memory copy
    // still works for as long as the app is alive, and a provider mid-job is not signed out by a
    // keystore that will not accept a write.
    stubApi(() => ({ status: 200, body: TOKENS }));
    const store = await session();
    keystore.failWrites = true;

    const opened = await store.verifyCode("+213555000000", "123456");

    expect(opened.user.phoneMasked).toBe("+213•••• ••12");
    expect(store.accessToken()).toBe("access-1");
  });

  it("signs out through the API, then clears the keystore even when the call fails", async () => {
    stubApi(() => ({ status: 200, body: TOKENS }));
    const store = await session();
    await store.verifyCode("+213555000000", "123456");

    // The revocation call throws (no network): the local drop must still happen, or the app keeps a
    // session the server has already revoked.
    vi.stubGlobal(
      "fetch",
      vi.fn(() => Promise.reject(new Error("offline"))),
    );
    await store.signOut();

    expect(store.accessToken()).toBeNull();
    expect(keystore.values.has("roadhelp.provider.credentials")).toBe(false);
  });

  it("refreshes ONCE and retries a call the expired token was refused for", async () => {
    // A provider on duty for a quarter of an hour used to start getting 401s on every screen: the
    // access token lives 15 minutes, and nothing exchanged it. `apiRequest` is the wrapper that does,
    // and this asserts the shape that matters — one refresh, one retry, the NEW token on the retry.
    stubApi(() => ({ status: 200, body: TOKENS }));
    const store = await session();
    await store.verifyCode("+213555000000", "123456");
    apiCalls.length = 0;

    let offers = 0;
    stubApi((path) => {
      if (path === "/auth/refresh") {
        return {
          status: 200,
          body: { ...TOKENS, accessToken: "access-2", refreshToken: "refresh-2" },
        };
      }
      offers += 1;
      return offers === 1
        ? {
            status: 401,
            body: {
              type: "about:blank",
              title: "Unauthenticated",
              status: 401,
              code: "unauthenticated",
            },
          }
        : { status: 200, body: { offers: [] } };
    });

    const result = await store.apiRequest((api) => api.listProviderOffers());

    expect(result.offers).toEqual([]);
    expect(offers).toBe(2);
    expect(apiCalls.filter((call) => call.url.includes("/auth/refresh"))).toHaveLength(1);
    const retried = apiCalls.filter((call) => call.url.includes("/providers/me/offers")).at(-1);
    expect(retried?.authorize).toBe("Bearer access-2");
  });

  it("does not retry a 401 when the refresh is refused, and signs out", async () => {
    stubApi(() => ({ status: 200, body: TOKENS }));
    const store = await session();
    await store.verifyCode("+213555000000", "123456");
    apiCalls.length = 0;

    let offers = 0;
    stubApi((path) => {
      if (path === "/auth/refresh") {
        return {
          status: 401,
          body: {
            type: "about:blank",
            title: "Unauthenticated",
            status: 401,
            code: "invalid_refresh",
          },
        };
      }
      offers += 1;
      return {
        status: 401,
        body: {
          type: "about:blank",
          title: "Unauthenticated",
          status: 401,
          code: "unauthenticated",
        },
      };
    });

    await expect(store.apiRequest((api) => api.listProviderOffers())).rejects.toBeTruthy();

    // ONE business call: a second 401 after a fresh token is an authorization answer, not an expiry,
    // and a loop would hide the difference. The refused refresh ends the session.
    expect(offers).toBe(1);
    expect(store.accessToken()).toBeNull();
  });

  it("treats an unreadable keystore value as signed out, not as a crash", async () => {
    // A value written by an older build (or a truncated write) is not JSON. `JSON.parse` throwing
    // inside the boot promise would reject with nobody holding it and show a blank screen; the app
    // must instead drop the entry and present the login.
    keystore.values.set("roadhelp.provider.credentials", "not-json{");
    stubApi(() => ({ status: 200, body: TOKENS }));
    const store = await session();

    expect(await store.restoreSession()).toBeNull();
    expect(store.accessToken()).toBeNull();
    expect(keystore.values.has("roadhelp.provider.credentials")).toBe(false);
  });

  it("asks for a code without telling the caller whether the account exists", async () => {
    stubApi(() => ({ status: 200, body: { sent: true, channel: "SMS", expiresInSeconds: 300 } }));
    const store = await session();

    expect(await store.requestCode("+213555000000")).toBe(true);

    stubApi(() => ({ status: 429, body: { code: "rate_limited" } }));
    expect(await store.requestCode("+213555000000")).toBe(false);
  });
});
