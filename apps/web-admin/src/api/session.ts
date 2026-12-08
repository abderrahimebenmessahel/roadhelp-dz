/**
 * The admin session: OTP login, an in-memory access token, a tab-scoped refresh token.
 *
 * The same scheme as the customer PWA (KL-37), for the same reasons: a token in `localStorage`
 * outlives the tab and survives on a shared machine, and an admin dashboard on a desk is exactly a
 * shared machine. The access token lives in module memory; the refresh token in `sessionStorage` and
 * rotates on every use; a refused refresh signs out.
 *
 * WHAT IS DIFFERENT: the role gate. A signed-in CUSTOMER is a valid API session and not a valid
 * operator, so `verifyCode` returns the role and the app refuses to render the dashboard for anyone
 * outside ADMIN / SUPER_ADMIN / MODERATOR — before a single admin route is called.
 */

import type { UserRole } from "@roadhelp/shared";
import { parseError, request } from "./base.js";

const REFRESH_KEY = "roadhelp.admin.refreshToken";

/** The roles the dashboard accepts. The API checks again on every route. */
export const STAFF_ROLES: readonly UserRole[] = ["ADMIN", "SUPER_ADMIN", "MODERATOR"];

export interface Session {
  readonly user: { readonly id: string; readonly role: UserRole; readonly phoneMasked?: string };
}

interface AuthTokens {
  readonly accessToken: string;
  readonly refreshToken: string;
  readonly expiresIn: number;
  readonly user: { readonly id: string; readonly role: UserRole; readonly phoneMasked?: string };
}

let session: Session | null = null;
let accessTokenValue: string | null = null;
let refreshing: Promise<Session | null> | null = null;

/** The masked phone of the signed-in operator, for the header. */
export function currentSession(): Session | null {
  return session;
}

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
    // A browser that refuses storage still has the in-memory session; a reload signs out.
  }
}

function clearRefreshToken(): void {
  try {
    window.sessionStorage.removeItem(REFRESH_KEY);
  } catch {
    // Nothing to clear.
  }
}

function announce(next: Session | null): void {
  session = next;
}

function toSession(tokens: AuthTokens): Session {
  return {
    user: {
      id: tokens.user.id,
      role: tokens.user.role,
      ...(tokens.user.phoneMasked === undefined ? {} : { phoneMasked: tokens.user.phoneMasked }),
    },
  };
}

/** Ask for a code. The API never says whether the number has an account. */
export async function requestCode(phone: string): Promise<boolean> {
  try {
    const response = await request("/auth/otp/request", {
      method: "POST",
      body: JSON.stringify({ phone }),
    });
    return response.ok;
  } catch {
    return false;
  }
}

/**
 * Verify a code and open a session — or refuse a non-staff account.
 *
 * A refusal is NOT a failed login the UI can "try again": the credentials were valid, the account is
 * simply not an operator. The error says so, and no token is stored.
 */
export async function verifyCode(phone: string, code: string): Promise<Session> {
  const response = await request("/auth/otp/verify", {
    method: "POST",
    body: JSON.stringify({ phone, code, deviceName: "admin-dashboard" }),
  });
  if (!response.ok) throw await parseError(response);
  const tokens = (await response.json()) as AuthTokens;
  if (!STAFF_ROLES.includes(tokens.user.role)) {
    // Do not keep the tokens: a customer session on the admin origin is a credential with no use
    // and a risk with many. Revoke the family server-side too, or a token issued to a customer
    // account would outlive the refusal (Phase 5 review).
    await request("/auth/logout", {
      method: "POST",
      body: JSON.stringify({ refreshToken: tokens.refreshToken }),
    }).catch(() => undefined);
    throw new Error("forbidden_role");
  }
  accessTokenValue = tokens.accessToken;
  writeRefreshToken(tokens.refreshToken);
  const next = toSession(tokens);
  announce(next);
  return next;
}

/**
 * Rotate the refresh token. Single-flight, because two rotations of one token revoke each other.
 *
 * ONLY a refused refresh (401) ends the session. A dead network is the network; signing an operator
 * out mid-review for it would lose their place for no security gain (the Phase 4 audit's F3).
 */
export async function refreshSession(): Promise<Session | null> {
  if (refreshing !== null) return refreshing;
  const presented = readRefreshToken();
  if (presented === null) {
    announce(null);
    accessTokenValue = null;
    return null;
  }
  refreshing = (async () => {
    try {
      const response = await request("/auth/refresh", {
        method: "POST",
        body: JSON.stringify({ refreshToken: presented }),
      });
      if (!response.ok) {
        if (response.status === 401) {
          clearRefreshToken();
          accessTokenValue = null;
          announce(null);
        }
        return null;
      }
      const tokens = (await response.json()) as AuthTokens;
      // The gate applies to RESTORE too, not only to sign-in: a role can be demoted while a refresh
      // token is alive, and a dashboard that renders for a non-staff account is a UI that lies even
      // though every API route would refuse it (Phase 5 review). Revoke the rotated family first.
      if (!STAFF_ROLES.includes(tokens.user.role)) {
        clearRefreshToken();
        accessTokenValue = null;
        announce(null);
        await request("/auth/logout", {
          method: "POST",
          body: JSON.stringify({ refreshToken: tokens.refreshToken }),
        }).catch(() => undefined);
        return null;
      }
      accessTokenValue = tokens.accessToken;
      writeRefreshToken(tokens.refreshToken);
      const next = toSession(tokens);
      announce(next);
      return next;
    } catch {
      return null;
    } finally {
      refreshing = null;
    }
  })();
  return refreshing;
}

/** Exchange the stored refresh token on boot. */
export async function restoreSession(): Promise<Session | null> {
  if (session !== null) return session;
  if (readRefreshToken() === null) return null;
  return refreshSession();
}

/** Sign out locally, then revoke the family server-side. A failed revoke still signs out. */
export async function signOut(): Promise<void> {
  const presented = readRefreshToken();
  clearRefreshToken();
  accessTokenValue = null;
  announce(null);
  if (presented === null) return;
  try {
    await request("/auth/logout", {
      method: "POST",
      body: JSON.stringify({ refreshToken: presented }),
    });
  } catch {
    // The token's own expiry is the backstop.
  }
}

/**
 * One authenticated admin call: refresh once on a stale token or a 401, then retry once.
 *
 * An access token lives 15 minutes; without this wrapper an operator who left the dashboard open
 * over lunch would see every screen fail with a 401 and no obvious way back.
 */
export async function apiRequest(path: string, init: RequestInit = {}): Promise<Response> {
  const send = (): Promise<Response> =>
    request(
      path,
      init,
      accessTokenValue === null ? {} : { Authorization: `Bearer ${accessTokenValue}` },
    );
  let response = await send();
  if (response.status !== 401) return response;
  const renewed = await refreshSession();
  if (renewed === null) return response;
  response = await send();
  return response;
}
