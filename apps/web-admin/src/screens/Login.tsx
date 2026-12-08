/**
 * The operator sign-in: phone, one-time code, and a role gate.
 *
 * The API answers the same for a known and an unknown number (no account-enumeration oracle), so the
 * screen says "code sent" and never "account found". A valid CUSTOMER login is refused AFTER the
 * token exchange, because the account is real and not an operator — and the refusal keeps no token.
 */

import { useState, type ReactElement } from "react";
import type { Session } from "../api/session.js";
import { requestCode, verifyCode } from "../api/session.js";
import { ApiError } from "../api/base.js";
import type { Translator } from "../i18n/messages.js";
import { TextField } from "../components/shared.js";

export interface LoginProps {
  readonly t: Translator;
  readonly onSignedIn: (session: Session) => void;
}

export function Login({ t, onSignedIn }: LoginProps): ReactElement {
  const [phone, setPhone] = useState("+213");
  const [code, setCode] = useState("");
  const [phase, setPhase] = useState<"phone" | "code">("phone");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<"send" | "code" | "role" | null>(null);

  async function send(): Promise<void> {
    setBusy(true);
    setError(null);
    const sent = await requestCode(phone.trim());
    setBusy(false);
    if (!sent) {
      setError("send");
      return;
    }
    setPhase("code");
  }

  async function verify(): Promise<void> {
    setBusy(true);
    setError(null);
    try {
      const session = await verifyCode(phone.trim(), code.trim());
      onSignedIn(session);
    } catch (cause) {
      setError(
        cause instanceof ApiError || cause instanceof Error
          ? cause.message === "forbidden_role"
            ? "role"
            : "code"
          : "code",
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="login" aria-labelledby="login-heading">
      <h2 id="login-heading">{t("login.title")}</h2>
      <p>{t("login.body")}</p>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          void (phase === "phone" ? send() : verify());
        }}
      >
        <TextField
          id="login-phone"
          label={t("login.phone")}
          type="tel"
          required
          value={phone}
          onChange={setPhone}
        />
        {phase === "code" ? (
          <>
            <p role="status">{t("login.codeSent")}</p>
            <TextField
              id="login-code"
              label={t("login.code")}
              required
              value={code}
              onChange={setCode}
            />
          </>
        ) : null}
        {error !== null ? (
          <p className="error" role="alert">
            {error === "send"
              ? t("login.sendFailed")
              : error === "role"
                ? t("login.roleRefused")
                : t("login.codeWrong")}
          </p>
        ) : null}
        <button type="submit" disabled={busy || phone.trim().length < 9}>
          {busy ? t("common.loading") : phase === "phone" ? t("login.send") : t("login.verify")}
        </button>
      </form>
    </section>
  );
}
