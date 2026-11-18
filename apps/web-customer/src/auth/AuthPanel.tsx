/**
 * The sign-in panel: the real OTP flow (KL-37).
 *
 * THE PHONE NUMBER IS THE IDENTITY (ADR-0007). There is no password to leak and no username to
 * enumerate, so this screen is a phone field, a code field, and nothing else — no "forgot password",
 * no "create account" (an account is created by the first successful code), and no hint about
 * whether a number is registered.
 *
 * The copy is deliberately the same whatever the API answered: the OTP request route does not tell a
 * caller whether an account exists, because that difference is an account-enumeration oracle, and the
 * screen matches — it says "if this number has an account, a code is on its way", never "no such
 * account". A caller who learns nothing from the response cannot build a list of who uses the app.
 *
 * In this deployment the code is delivered by the development adapter, which PRINTS it to the API's
 * log (`OTP_DELIVERER=console`): that is honest for a local stack, and it is refused in production by
 * the adapter itself (docs/KNOWN-LIMITS.md KL-25). The screen therefore never shows a code and never
 * offers to resend one silently.
 */

import { useState, type ReactElement } from "react";
import type { Locale } from "@roadhelp/shared";
import { requestCode, verifyCode } from "../api/session.js";
import type { Session } from "../api/session.js";

export interface AuthPanelProps {
  readonly locale: Locale;
  /** Translate a key, so this component stays free of the app's i18n module. */
  readonly t: (key: string, params?: Record<string, string>) => string;
  /** Called with the session once a code is verified, so the app can retry what was interrupted. */
  readonly onSignedIn: (session: Session) => void;
}

/** What the panel is doing, which decides which field is on screen. */
type Phase = "phone" | "sent";

export function AuthPanel({ locale, t, onSignedIn }: AuthPanelProps): ReactElement {
  const [phase, setPhase] = useState<Phase>("phone");
  const [phone, setPhone] = useState("");
  const [code, setCode] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  // A wrong code is a field error, not a screen change: the driver retypes the same code on the same
  // screen, and the phone they already typed is not thrown away.
  async function send(event: React.FormEvent): Promise<void> {
    event.preventDefault();
    setBusy(true);
    setError(null);
    const accepted = await requestCode(phone);
    setBusy(false);
    if (accepted) {
      setPhase("sent");
      return;
    }
    // The request itself failed (no network, or the per-address budget is spent). The number is left
    // in place so a retry is one tap.
    setError(t("auth.sendFailed"));
  }

  async function verify(event: React.FormEvent): Promise<void> {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const session = await verifyCode(phone, code);
      onSignedIn(session);
    } catch {
      // The API answers the SAME error for a wrong code and an expired one (docs/SECURITY.md §3-E),
      // and so must the screen: telling them apart would tell a caller when a code stopped working.
      setError(t("auth.codeWrong"));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="auth" aria-label={t("auth.title")} dir={locale === "ar" ? "rtl" : "ltr"}>
      <h2>{t("auth.title")}</h2>
      <p className="auth__body">{t("auth.body")}</p>

      {phase === "phone" ? (
        <form className="auth__form" onSubmit={(event) => void send(event)}>
          <label htmlFor="auth-phone">{t("auth.phone")}</label>
          {/* `type="tel"` so a phone opens the dial keypad; `inputMode` for the browsers that read it
              first, `autoComplete` so the device offers the number the driver already is. */}
          <input
            id="auth-phone"
            name="phone"
            type="tel"
            inputMode="tel"
            autoComplete="tel"
            required
            placeholder="+213…"
            value={phone}
            onChange={(event) => setPhone(event.target.value)}
          />
          <button type="submit" disabled={busy || phone.trim().length === 0}>
            {busy ? t("auth.sending") : t("auth.sendCode")}
          </button>
        </form>
      ) : (
        <form className="auth__form" onSubmit={(event) => void verify(event)}>
          <p aria-live="polite">{t("auth.sent", { phone })}</p>
          <label htmlFor="auth-code">{t("auth.code")}</label>
          <input
            id="auth-code"
            name="code"
            type="text"
            inputMode="numeric"
            autoComplete="one-time-code"
            required
            value={code}
            onChange={(event) => setCode(event.target.value)}
          />
          <button type="submit" disabled={busy || code.trim().length === 0}>
            {busy ? t("auth.verifying") : t("auth.verify")}
          </button>
          <button type="button" className="auth__back" onClick={() => setPhase("phone")}>
            {t("common.back")}
          </button>
        </form>
      )}

      {error === null ? null : (
        <p className="auth__error" role="alert">
          {error}
        </p>
      )}
    </section>
  );
}

/** The signed-in state, shown once a session exists. */
export function SessionBadge({
  phone,
  locale,
  t,
  onSignOut,
}: {
  readonly phone: string;
  readonly locale: Locale;
  readonly t: (key: string, params?: Record<string, string>) => string;
  readonly onSignOut: () => void;
}): ReactElement {
  return (
    <section className="session" dir={locale === "ar" ? "rtl" : "ltr"}>
      <span className="session__phone">{phone}</span>
      <button type="button" className="session__signout" onClick={onSignOut}>
        {t("auth.signOut")}
      </button>
    </section>
  );
}
