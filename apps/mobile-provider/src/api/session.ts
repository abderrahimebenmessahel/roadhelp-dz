/**
 * The provider app's session: the OTP flow, and where the tokens live.
 *
 * WHY THIS IS NOT THE BROWSER'S SCHEME (KL-37's sibling). A React Native app has something a browser
 * never does: a KEYSTORE. `expo-secure-store` puts a value in iOS's Keychain and Android's Keystore
 * (EncryptedSharedPreferences), which are hardware-backed, not readable by another app, and not
 * cleared by a cache wipe. So the token pair can be persisted here in a way a browser's localStorage
 * cannot, and a provider who closes the app mid-job does not lose their session.
 *
 * Two rules still hold, for the same reasons as in the browser:
 *
 *  1. A refused refresh signs out. The refresh token rotates on every use (ADR-0007), so a stale one
 *     means the family was revoked — and a family revoked while the account is suspended must not
 *     look like an offline blip.
 *  2. Concurrent refreshes share one flight. Two rotations of the same token revoke each other, and
 *     two screens mounting at once is the ordinary case in an app with tabs.
 *
 * WHAT IS NOT VERIFIED HERE: whether the keystore actually holds a value on a DEVICE. The adapter is
 * faked in the tests and this environment has no phone or emulator (docs/KNOWN-LIMITS.md), so what is
 * proven is the app's use of it — when it writes, when it reads, and that it clears on sign-out.
 */

import * as SecureStore from "expo-secure-store";
import { RoadHelpApiClient, type AuthTokens, type AuthenticatedUser } from "@roadhelp/api-client";
import { apiCode, apiStatus } from "./errors";
import { observedFetch } from "./diagnostics";

/**
 * Where the credentials are kept.
 *
 * One key, and it holds the pair plus the masked account view: on a device the keystore is not
 * enumerable, so two keys would be two places to look for one session rather than two secrets. The
 * user view is stored because it is ALREADY masked by the API (docs/SECURITY.md §3-I) and because a
 * restore that invented a blank one would render an empty screen rather than a signed-out one.
 */
const CREDENTIALS_KEY = "roadhelp.provider.credentials";

/** The API's address. A phone cannot reach the host's `localhost`, so the host is configurable. */
const runtimeEnv = (globalThis as { process?: { env?: Record<string, string | undefined> } })
  .process?.env;

export const API_BASE_URL: string =
  runtimeEnv?.["EXPO_PUBLIC_API_URL"] ?? "http://10.0.2.2:4000/v1";

/** The account, as the API reports it: masked phone, role, locale, consent. */
export type SessionUser = AuthenticatedUser;

export interface Session {
  readonly user: SessionUser;
}

/** The pair the keystore holds, with the masked account the API reported. */
interface StoredCredentials {
  readonly accessToken: string;
  readonly refreshToken: string;
  /** Epoch milliseconds after which the access token must be refreshed before use. */
  readonly expiresAt: number;
  readonly user: SessionUser;
}

/** A store that can fail: a locked keystore throws, and the app must survive that. */
export interface SecureStoreLike {
  getItemAsync(key: string): Promise<string | null>;
  setItemAsync(key: string, value: string): Promise<void>;
  deleteItemAsync(key: string): Promise<void>;
}

const store: SecureStoreLike = {
  getItemAsync: (key) => SecureStore.getItemAsync(key),
  setItemAsync: (key, value) => SecureStore.setItemAsync(key, value),
  deleteItemAsync: (key) => SecureStore.deleteItemAsync(key),
};

let credentials: StoredCredentials | null = null;
let session: Session | null = null;

/**
 * Bumped by every sign-out, and captured by every refresh.
 *
 * A refresh can be in flight when the provider signs out; its answer arrives after the local session
 * is gone. Without this counter the late response would persist the new pair and announce a session
 * on a device the provider had just signed out of — the failure mode the security audit named F4.
 */
let generation = 0;

/** The listeners React subscribes to (see `useSession`). */
const listeners = new Set<(session: Session | null) => void>();

/** A restore in flight, so a double mount does not spend the refresh token twice. */
let restoring: Promise<Session | null> | null = null;

/** A refresh in flight, so five concurrent 401s do not rotate five times. */
let refreshing: Promise<Session | null> | null = null;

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
      // A screen that throws while re-rendering must not take the session store down with it.
    }
  }
}

export function currentSession(): Session | null {
  return session;
}

/** The access token for an outgoing request, or null when there is no session. */
export function accessToken(): string | null {
  return credentials?.accessToken ?? null;
}

/**
 * The client, built with the CURRENT access token.
 *
 * A new client per call rather than one long-lived one with a mutable token: the api-client option is
 * readonly, and a client born with yesterday's token is exactly the bug a readonly option prevents.
 */
export function client(): RoadHelpApiClient {
  return new RoadHelpApiClient({
    baseUrl: API_BASE_URL,
    accessToken: accessToken(),
    // Every call goes through the development recorder, so the diagnostics screen sees failures the
    // screens never surfaced (a 401 on a poll, a problem code on an action).
    fetchImpl: observedFetch(API_BASE_URL),
  });
}

/**
 * Run one authenticated call, refreshing once when the token is stale or refused.
 *
 * WHY THIS EXISTS: the access token lives 15 minutes. Before this, every screen called `client()`
 * directly, so a provider who had been on duty for a quarter of an hour started getting 401s on the
 * offers list and the job buttons — the app looked broken and the only cure was a restart. The
 * browser app has the same wrapper for the same reason (KL-37's sibling); a refresh token that
 * rotates exists precisely so this exchange can happen silently.
 *
 * ONE retry, never a loop: a second 401 after a fresh token is an authorization answer, not an
 * expiry, and retrying it would hide the difference. A refresh that the network refused leaves the
 * original 401 to surface (the caller's own failure message) rather than signing the provider out.
 */
export async function apiRequest<T>(call: (api: RoadHelpApiClient) => Promise<T>): Promise<T> {
  if (needsRefresh()) await refreshSession();
  try {
    return await call(client());
  } catch (cause) {
    if (!isUnauthorized(cause)) throw cause;
    const renewed = await refreshSession();
    if (renewed === null) throw cause;
    return await call(client());
  }
}

/** True when the API answered 401: the one failure a fresh access token may cure. */
function isUnauthorized(cause: unknown): boolean {
  return apiStatus(cause) === 401;
}

function toCredentials(tokens: AuthTokens): StoredCredentials {
  return {
    accessToken: tokens.accessToken,
    refreshToken: tokens.refreshToken,
    // The 15 seconds subtracted are the same reason the browser subtracts them: a token that expires
    // in one second is not a valid token, and a request sent with one fails for the wrong reason.
    expiresAt: Date.now() + tokens.expiresIn * 1000 - 15_000,
    user: tokens.user,
  };
}

/** True when the access token is gone or about to be, so the caller must refresh first. */
export function needsRefresh(): boolean {
  if (credentials === null) return false;
  return credentials.expiresAt <= Date.now();
}

/** Ask for a code on the phone number. The API never says whether the account exists. */
export async function requestCode(phone: string): Promise<boolean> {
  try {
    await client().requestOtp({ phone });
    return true;
  } catch {
    // No network, or the per-address budget is spent. The screen says "could not send", which is the
    // same answer it gives for a number that has no account — by design.
    return false;
  }
}

/** Verify a code and open a session. Throws on a wrong or expired code: the API answers the same for both. */
export async function verifyCode(phone: string, code: string): Promise<Session> {
  const tokens = await client().verifyOtp({ phone, code, deviceName: deviceName() });
  return persist(tokens);
}

/** Store the pair in the keystore and open the session. */
async function persist(tokens: AuthTokens): Promise<Session> {
  credentials = toCredentials(tokens);
  announce({ user: tokens.user });
  try {
    await store.setItemAsync(CREDENTIALS_KEY, JSON.stringify(credentials));
  } catch {
    // A locked keystore costs the session at the next cold start, not this one: the in-memory copy
    // still works for as long as the app is alive, and a provider mid-job is not signed out by a
    // keystore that refuses to be written.
  }
  return { user: tokens.user };
}

/**
 * Rotate the refresh token for a new access token.
 *
 * The single-flight is what keeps two callers from both spending the same token: each rotation kills
 * the one presented, so a second caller would be refused and the whole family revoked.
 */
export async function refreshSession(): Promise<Session | null> {
  if (refreshing !== null) return refreshing;
  const presented = credentials?.refreshToken;
  if (presented === undefined) return null;

  const startedAt = generation;
  refreshing = (async () => {
    try {
      const tokens = await client().refreshSession({ refreshToken: presented });
      // The provider signed out while this was in flight: the rotated pair must NOT be written back
      // to the keystore, or the next launch is signed in again.
      if (generation !== startedAt) return null;
      return await persist(tokens);
    } catch (cause) {
      // ONLY a refused refresh ends the session. A DNS failure, a timeout or a 5xx is the network,
      // and signing out for it strands a provider who is already offline: the next start needs the
      // same connection to request a code. The audit named this F3.
      if (isRefusedRefresh(cause)) {
        await signOutLocally();
        return null;
      }
      return null;
    } finally {
      refreshing = null;
    }
  })();
  return refreshing;
}

/** True when the API SAID no: a 401 or the documented `invalid_refresh` code — not a transport error. */
function isRefusedRefresh(cause: unknown): boolean {
  return apiStatus(cause) === 401 || apiCode(cause) === "invalid_refresh";
}

/**
 * True when a value read back from the keystore is a credential pair this app can use.
 *
 * The keystore holds what a PREVIOUS build wrote, and `JSON.parse` on a corrupt value throws inside
 * the boot promise: `void restoreSession()` would then reject with nobody holding it, and the app
 * would show a blank screen instead of a login. Validating the shape turns "unreadable" into
 * "signed out", which is the only safe reading of a value this app cannot use.
 */
function isStoredCredentials(value: unknown): value is StoredCredentials {
  if (typeof value !== "object" || value === null) return false;
  const shape = value as Record<string, unknown>;
  return (
    typeof shape["accessToken"] === "string" &&
    typeof shape["refreshToken"] === "string" &&
    typeof shape["expiresAt"] === "number" &&
    typeof shape["user"] === "object" &&
    shape["user"] !== null
  );
}

/** Restore a session when the app boots, from the keystore. */
export function restoreSession(): Promise<Session | null> {
  if (session !== null) return Promise.resolve(session);
  if (restoring === null) {
    restoring = (async () => {
      const raw = await store.getItemAsync(CREDENTIALS_KEY);
      if (raw === null) {
        announce(null);
        return null;
      }
      let read: unknown;
      try {
        read = JSON.parse(raw);
      } catch {
        read = null;
      }
      if (!isStoredCredentials(read)) {
        // Unreadable or written by an older build: the keystore entry is not a session, so it is
        // dropped rather than retried at every boot.
        await signOutLocally();
        return null;
      }
      const parsed = read;
      credentials = parsed;
      // An expired access token is exchanged before claiming a session exists: a cold start three
      // days later must not show a signed-in screen whose every call fails 401.
      if (parsed.expiresAt <= Date.now()) return refreshSession();
      announce({ user: parsed.user });
      return session;
    })().finally(() => {
      restoring = null;
    });
  }
  return restoring;
}

/**
 * Drop the session locally, without the network call.
 *
 * AWAITED, including the keystore delete: a sign-out that resolves before the key is gone leaves the
 * credentials on disk if the process dies in between, and the next launch signs the provider back in
 * on a device they believed signed out (the audit's F5).
 */
async function signOutLocally(): Promise<void> {
  generation += 1;
  credentials = null;
  announce(null);
  try {
    await store.deleteItemAsync(CREDENTIALS_KEY);
  } catch {
    // The in-memory copy is gone, which is what matters while the app lives. A keystore that refuses
    // a delete is reported by the next launch's restore, which will find the stale pair.
  }
}

/**
 * Sign out: tell the server to revoke the family, then drop the local session.
 *
 * Both happen, and the local drop happens even when the call throws — a signed-out app on a dead
 * network is the desired outcome, not a stuck one.
 */
export async function signOut(): Promise<void> {
  const presented = credentials?.refreshToken;
  await signOutLocally();
  if (presented === undefined) return;
  try {
    // NO access token on this client, deliberately: `/auth/logout` authenticates with the refresh
    // token in the BODY, and putting a 30-day credential in an Authorization header is a header that
    // proxies and APM tooling are likelier to record (the audit's F2).
    const revoking = new RoadHelpApiClient({ baseUrl: API_BASE_URL });
    await revoking.logoutSession({ refreshToken: presented });
  } catch {
    // The token's own expiry is the backstop; a failed call must still leave this app signed out.
  }
}

/** A device name for the audit trail: which phone signed in, not who was using it. */
function deviceName(): string {
  return "mobile-provider";
}
