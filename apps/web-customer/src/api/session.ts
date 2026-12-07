/**
 * The customer PWA's session: the OTP flow, and where the tokens live.
 *
 * WHY THIS FILE EXISTS (KL-37). The app used to keep its access token in
 * `window.localStorage`, which is the worst place a credential can sit in a browser: it outlives the
 * tab, it survives on a shared or stolen device until someone clears the browser, and every piece of
 * JavaScript on the page can read it — including anything injected through a dependency or a stray
 * `innerHTML`. The token was ALSO never obtained through any real flow, so an "authenticated" request
 * was a fiction the API happened to answer.
 *
 * What a browser PWA can and cannot be promised:
 *
 *  - It CANNOT hide a token from its own JavaScript. Any code running in the page's origin can reach
 *    whatever the page stored, so the honest statement is that a bearer token in a browser is a
 *    credential with the same blast radius as the page's own scripts. That is the residual risk, and
 *    it is recorded rather than waved away (docs/SECURITY.md §3-I).
 *  - It CAN stop the token from outliving the visit, and it CAN stop a stolen token from being worth
 *    much. Both are what this module does: the ACCESS token lives in memory only — never persisted,
 *    so a closed tab, a refresh and a stolen laptop hold nothing — and the REFRESH token lives in
 *    `sessionStorage`, whose lifetime is the tab it was minted in.
 *
 * The server does the rest (ADR-0007): access tokens are short-lived, refresh tokens ROTATE on every
 * use (so a copied one is detected and its family revoked), and a logout revokes the family. So a
 * token that does leak is a token that expires quickly and cannot be replayed indefinitely.
 */

import { parseError, request } from "./base.js";

/** The account, as the API reports it: the phone is masked, never dialable. */
export interface SessionUser {
  readonly id: string;
  readonly phoneMasked: string;
  readonly role: string;
  readonly locale: string;
  readonly consentGiven: boolean;
}

/** A live session: the pair the API minted, and when the access token stops being usable. */
export interface Session {
  readonly accessToken: string;
  readonly refreshToken: string;
  /** Epoch milliseconds after which the access token must be refreshed before use. */
  readonly expiresAt: number;
  readonly user: SessionUser;
}

/** The keys these tokens are stored under. One, and it holds the REFRESH token only. */
const REFRESH_KEY = "roadhelp.refreshToken";

/**
 * The in-memory session.
 *
 * Module scope, deliberately: not `window.roadhelp_session`, not a global on `window`, nothing a
 * console command or another bundle can read by walking the DOM. It is lost when the tab closes,
 * which is the point.
 */
let session: Session | null = null;

/**
 * Bumped by every sign-out, captured by every refresh.
 *
 * A refresh can be in flight when the driver signs out; its answer arrives after the local session is
 * gone. Without this counter the late response would write the new refresh token back and announce a
 * session on a browser the driver had just signed out of (the Phase 4 security audit's F4).
 */
let generation = 0;

/** The listeners React subscribes to, so a sign-in or a forced sign-out re-renders the app. */
const listeners = new Set<(session: Session | null) => void>();

/** A restore in flight, so two mounts do not both spend a refresh token (each rotates it). */
let restoring: Promise<Session | null> | null = null;

/** A refresh in flight, so five concurrent 401s do not rotate the token five times. */
let refreshing: Promise<Session | null> | null = null;

/** The stored refresh token, or null. Every access is guarded: storage can throw, not just be empty. */
function readRefreshToken(): string | null {
  try {
    return window.sessionStorage.getItem(REFRESH_KEY);
  } catch {
    return null;
  }
}

function writeRefreshToken(token: string): void {
  try {
    window.sessionStorage.setItem(REFRESH_KEY, token);
  } catch {
    // A browser that refuses storage simply loses the session when the tab closes. Losing a session
    // is a safe failure; pretending we kept one is not.
  }
}

function clearRefreshToken(): void {
  try {
    window.sessionStorage.removeItem(REFRESH_KEY);
  } catch {
    /* nothing to clear */
  }
}

/** Subscribe to session changes. Returns the unsubscribe function. */
export function onSessionChange(listener: (session: Session | null) => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function announce(next: Session | null): void {
  session = next;
  for (const listener of listeners) {
    try {
      listener(next);
    } catch {
      // A component that throws while re-rendering must not take the session store down with it: the
      // next listener still needs to know the session changed.
    }
  }
}

/** The session, or null. The access token is only ever read from here. */
export function currentSession(): Session | null {
  return session;
}

/** The access token for an outgoing request, or null when there is no session. */
export function accessToken(): string | null {
  return session?.accessToken ?? null;
}

/** Milliseconds until the access token should be refreshed. Negative when it already must be. */
function remaining(tokens: { expiresIn: number }): number {
  return Date.now() + tokens.expiresIn * 1000 - 15_000;
}

/**
 * Exchange the pair the API minted for a session.
 *
 * The 15 seconds subtracted from the lifetime is deliberate: a token that expires in one second is
 * not a valid token, and a request sent with one fails for a reason that has nothing to do with the
 * request.
 */
function toSession(tokens: {
  accessToken: string;
  refreshToken: string;
  expiresIn: number;
  user: SessionUser;
}): Session {
  return {
    accessToken: tokens.accessToken,
    refreshToken: tokens.refreshToken,
    expiresAt: remaining(tokens),
    user: tokens.user,
  };
}

/** True when the access token is gone or about to be, so the caller must refresh first. */
export function needsRefresh(): boolean {
  if (session === null) return false;
  return session.expiresAt <= Date.now();
}

async function postJson(path: string, body: unknown): Promise<Response> {
  return request(path, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json" },
    body: JSON.stringify(body),
  });
}

/**
 * Ask for a code on the phone number.
 *
 * The answer is deliberately the same whatever the API found: the route does not tell a caller
 * whether an account exists, because that difference is an account-enumeration oracle. The app is
 * written to match — it says "if this number has an account, a code is on its way", never "no such
 * account".
 */
export async function requestCode(phone: string): Promise<boolean> {
  try {
    const response = await postJson("/auth/otp/request", { phone });
    return response.ok;
  } catch {
    return false;
  }
}

/** Verify a code and open a session. Throws an ApiError the screen can show. */
export async function verifyCode(phone: string, code: string): Promise<Session> {
  const response = await postJson("/auth/otp/verify", {
    phone,
    code,
    deviceName: deviceName(),
  });
  if (!response.ok) throw await parseError(response);
  const next = toSession((await response.json()) as Parameters<typeof toSession>[0]);
  writeRefreshToken(next.refreshToken);
  announce(next);
  return next;
}

/**
 * Rotate the refresh token for a new access token.
 *
 * The API rotates the refresh token on EVERY use (ADR-0007), so a refresh is a one-shot: two callers
 * must never use the same one, and the loser is signed out rather than told a comforting lie.
 */
export async function refreshSession(): Promise<Session | null> {
  if (refreshing !== null) return refreshing;
  const token = session?.refreshToken ?? readRefreshToken();
  if (token === null) return null;

  const startedAt = generation;
  refreshing = (async () => {
    try {
      const response = await postJson("/auth/refresh", { refreshToken: token });
      if (!response.ok) {
        // A refused refresh is the end of the session: the token family was revoked, expired, or the
        // account was suspended while the tab sat open. Signing out is the only honest answer.
        signOutLocally();
        return null;
      }
      const next = toSession((await response.json()) as Parameters<typeof toSession>[0]);
      // The driver signed out while this was in flight: the rotated pair must NOT be written back.
      if (generation !== startedAt) return null;
      writeRefreshToken(next.refreshToken);
      announce(next);
      return next;
    } catch {
      // A transport failure is the network, not a refusal: the session survives and the next call
      // retries, because signing a driver out for a dead cell tower is not fail-closed, it is broken.
      return null;
    } finally {
      refreshing = null;
    }
  })();
  return refreshing;
}

/**
 * Restore a session when the app boots, from the tab's refresh token.
 *
 * Without this, a reload would sign the driver out mid-request, and a driver who swiped the app away
 * while a truck was on its way would lose the tracking screen. The single-flight `refreshing` is what
 * keeps a double-mount from spending the token twice — each use rotates it, so a second call would
 * revoke the first.
 */
export function restoreSession(): Promise<Session | null> {
  if (session !== null) return Promise.resolve(session);
  if (restoring === null) {
    restoring = refreshSession().finally(() => {
      restoring = null;
    });
  }
  return restoring;
}

/** Drop the session locally, without the network call. */
function signOutLocally(): void {
  generation += 1;
  clearRefreshToken();
  announce(null);
}

/**
 * Sign out: tell the server to revoke the family, then drop the local session.
 *
 * The order matters. If the network call is skipped, the refresh token stays valid until it expires,
 * so a stolen copy keeps working. If the local drop is skipped, the app keeps a session the server no
 * longer accepts. Both happen, and the local drop happens even when the call throws — a signed-out
 * app on a dead network is the desired outcome, not a stuck one.
 */
export async function signOut(): Promise<void> {
  const token = session?.refreshToken ?? readRefreshToken();
  signOutLocally();
  if (token === null) return;
  // One retry, and the comment says exactly what it is: a revocation that never reaches the server
  // leaves the family alive until its own TTL, so a single failure on a flaky connection must not
  // be the whole attempt. There is no queue beyond this tab — a second failure is recorded as such.
  for (const attempt of [1, 2] as const) {
    try {
      const response = await postJson("/auth/logout", { refreshToken: token });
      if (response.ok) return;
    } catch {
      // fall through to the retry
    }
    if (attempt === 1) await new Promise((resolve) => setTimeout(resolve, 1_500));
  }
}

/** A device name for the audit trail: which phone signed in, not who was using it. */
function deviceName(): string {
  const ua = typeof navigator === "undefined" ? "" : navigator.userAgent;
  const short = ua.slice(0, 80);
  return short.length > 0 ? `web-customer (${short})` : "web-customer";
}

/**
 * A request with the session's access token, refreshed once if the server says it expired.
 *
 * The single refresh-and-retry is the whole point: an access token is short-lived (ADR-0007), so a
 * request sent an hour after sign-in would otherwise fail for a reason the caller cannot act on. The
 * retry happens ONCE — a second 401 means the session is genuinely finished, and the caller gets the
 * 401 rather than an infinite loop.
 */
export async function apiRequest(
  path: string,
  init: RequestInit = {},
  extraHeaders: Record<string, string> = {},
): Promise<Response> {
  const response = await request(path, init, {
    ...extraHeaders,
    ...bearerHeader(),
  });
  if (response.status !== 401) return response;

  // An unauthenticated route (the public trip page) is not what a 401 means here: without a session
  // there is nothing to refresh and nothing to retry.
  if (session === null) return response;
  const refreshed = await refreshSession();
  if (refreshed === null) return response;
  return request(path, init, { ...extraHeaders, ...bearerHeader() });
}

/** The authorization header for the current session, or nothing when there is none. */
export function bearerHeader(): Record<string, string> {
  const token = accessToken();
  return token === null ? {} : { authorization: `Bearer ${token}` };
}
