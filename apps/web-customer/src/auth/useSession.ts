/**
 * The session as React sees it (KL-37).
 *
 * The store in `api/session.ts` is deliberately framework-free — module state plus listeners — so it
 * can be unit-tested without a renderer and so the mobile app can copy the same shape. This hook is
 * the only React-specific part: it subscribes once and hands the view a session and a status.
 *
 * The `"restoring"` status is not decoration. On a reload the tab still holds a refresh token, so the
 * app exchanges it before deciding the driver is signed out; a screen that flashed "sign in" during
 * that exchange would send a mid-request driver to a login form while their truck was on its way.
 */

import { useEffect, useState } from "react";
import type { Session } from "../api/session.js";
import { currentSession, onSessionChange, restoreSession } from "../api/session.js";

export type SessionStatus = "restoring" | "signedIn" | "signedOut";

export interface SessionState {
  readonly status: SessionStatus;
  readonly session: Session | null;
  /** The masked phone the account signs in with; null when signed out. */
  readonly phone: string | null;
}

export function useSession(): SessionState {
  const [session, setSession] = useState<Session | null>(currentSession);
  // `false` at first render, always: the store begins with no session (a token is only ever obtained
  // by exchanging the refresh token), so "still restoring" is the honest starting state.
  const [restored, setRestored] = useState<boolean>(false);

  useEffect(() => {
    // A late sign-in (or a forced sign-out from a revoked token) must re-render the tree.
    const unsubscribe = onSessionChange(setSession);
    void restoreSession().then(() => {
      setRestored(true);
    });
    return unsubscribe;
  }, []);

  const status: SessionStatus =
    session === null ? (restored ? "signedOut" : "restoring") : "signedIn";
  return { status, session, phone: session?.user.phoneMasked ?? null };
}
