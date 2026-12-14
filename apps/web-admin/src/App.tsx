/**
 * The admin dashboard shell.
 *
 * Three states, in order: no session -> the operator sign-in; a session whose role is not staff ->
 * signed out with an explanation (the API refused it, the UI must not render around it); a staff
 * session -> the tabs.
 *
 * The tabs are real screens over real routes. There is no placeholder panel left: the Phase 4
 * scaffold named what was missing, and this phase replaces it with the verification queue, the live
 * map, tariffs, disputes, the audit log, metrics and directory moderation (docs/ROADMAP.md Phase 5).
 */

import { useEffect, useState, type ReactElement } from "react";

import { RtlProvider } from "@roadhelp/ui";
import type { Locale } from "@roadhelp/shared";

import {
  currentSession,
  restoreSession,
  signOut,
  STAFF_ROLES,
  type Session,
} from "./api/session.js";
import { DEFAULT_LOCALE, useMessages } from "./i18n/messages.js";
import { Login } from "./screens/Login.js";
import { Queue } from "./screens/Queue.js";
import { Live } from "./screens/Live.js";
import { Tariffs } from "./screens/Tariffs.js";
import { Disputes } from "./screens/Disputes.js";
import { Audit } from "./screens/Audit.js";
import { Metrics } from "./screens/Metrics.js";
import { Directory } from "./screens/Directory.js";
import { Pricing } from "./screens/Pricing.js";

type Tab =
  | "queue"
  | "live"
  | "tariffs"
  | "pricing"
  | "disputes"
  | "audit"
  | "metrics"
  | "directory";

const TABS: readonly Tab[] = [
  "queue",
  "live",
  "tariffs",
  "pricing",
  "disputes",
  "audit",
  "metrics",
  "directory",
];

export function App(): ReactElement {
  const [locale, setLocale] = useState<Locale>(DEFAULT_LOCALE);
  const [session, setSession] = useState<Session | null>(currentSession);
  const [tab, setTab] = useState<Tab>("queue");
  const [refused, setRefused] = useState(false);
  const t = useMessages(locale);

  useEffect(() => {
    document.documentElement.lang = locale;
    document.documentElement.dir = locale === "ar" ? "rtl" : "ltr";
  }, [locale]);

  useEffect(() => {
    void restoreSession().then((restored) => {
      if (restored === null) return;
      if (!STAFF_ROLES.includes(restored.user.role)) {
        // A valid CUSTOMER refresh token on this origin is not an operator; drop it rather than
        // render a dashboard whose every request would 403.
        setRefused(true);
        void signOut();
        return;
      }
      setSession(restored);
    });
  }, []);

  const isAdmin =
    session !== null && (session.user.role === "ADMIN" || session.user.role === "SUPER_ADMIN");

  return (
    <RtlProvider locale={locale}>
      <div className="admin-shell">
        <header className="admin-shell__header">
          <h1 className="admin-shell__title">{t("admin.title")}</h1>
          <div className="admin-shell__tools">
            <div className="lang" role="group" aria-label={t("admin.title")}>
              <button
                type="button"
                aria-pressed={locale === "fr"}
                onClick={() => {
                  setLocale("fr");
                }}
              >
                Français
              </button>
              <button
                type="button"
                aria-pressed={locale === "ar"}
                onClick={() => {
                  setLocale("ar");
                }}
              >
                العربية
              </button>
            </div>
            {session !== null ? (
              <>
                <span className="admin-shell__who">
                  {t("nav.signedInAs", {
                    phone: session.user.phoneMasked ?? t("common.unknown"),
                  })}
                </span>
                <button
                  type="button"
                  onClick={() => {
                    setSession(null);
                    void signOut();
                  }}
                >
                  {t("common.signOut")}
                </button>
              </>
            ) : null}
          </div>
        </header>

        <main className="admin-shell__main">
          {session === null ? (
            <>
              {refused ? (
                <p className="error" role="alert">
                  {t("login.roleRefused")}
                </p>
              ) : null}
              <Login
                t={t}
                onSignedIn={(next) => {
                  setRefused(false);
                  setSession(next);
                }}
              />
            </>
          ) : (
            <>
              <nav className="tabs" aria-label={t("admin.title")}>
                {TABS.map((entry) => (
                  <button
                    key={entry}
                    type="button"
                    aria-current={tab === entry ? "page" : undefined}
                    onClick={() => {
                      setTab(entry);
                    }}
                  >
                    {t(`nav.${entry}`)}
                  </button>
                ))}
              </nav>

              <div className="screen">
                {tab === "queue" ? <Queue t={t} isAdmin={isAdmin} /> : null}
                {tab === "live" ? <Live t={t} /> : null}
                {tab === "tariffs" ? <Tariffs t={t} locale={locale} isAdmin={isAdmin} /> : null}
                {tab === "pricing" ? <Pricing t={t} locale={locale} isAdmin={isAdmin} /> : null}
                {tab === "disputes" ? <Disputes t={t} /> : null}
                {tab === "audit" ? <Audit t={t} /> : null}
                {tab === "metrics" ? <Metrics t={t} /> : null}
                {tab === "directory" ? <Directory t={t} /> : null}
              </div>
            </>
          )}
        </main>
      </div>
    </RtlProvider>
  );
}
