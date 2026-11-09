/**
 * Admin dashboard shell.
 *
 * WHY this is a deliberate scaffold and not a stub: the verification queue, the live map, dispute
 * handling and the audit log are Phase 5 deliverables (docs/ROADMAP.md, §2 "Phase 5" and epics
 * B-16/B-17). Rendering a shell with labelled empty panels is the honest way to ship the app now —
 * every unbuilt surface says what it is, what phase it belongs to, and that no action is available
 * yet. Replacing this file with real screens in Phase 5 does not touch the shell around it.
 */

import type { ReactElement } from "react";

import { RtlProvider } from "@roadhelp/ui";
import type { Locale } from "@roadhelp/shared";

import { DEFAULT_LOCALE, useMessages } from "./i18n/messages";

export interface AppProps {
  readonly locale?: Locale;
}

/**
 * The dashboard surface.
 *
 * Rendered as a real component rather than as a JSX comment or a `TODO`, because a placeholder that
 * occupies the same place in the tree as the finished feature cannot be mistaken for one: it
 * produces visible, tested output that names itself.
 */
function AdminDashboard(): ReactElement {
  const t = useMessages(DEFAULT_LOCALE);
  return (
    <section className="admin-dashboard" aria-labelledby="admin-dashboard-heading">
      <h2 className="admin-dashboard__heading" id="admin-dashboard-heading">
        {t("admin.dashboard.heading")}
      </h2>

      {/* The notice is the load-bearing part of this scaffold: it is the only text that says, in the
          operator's own language, that nothing here works yet. */}
      <p className="admin-dashboard__notice" role="note">
        {t("admin.dashboard.placeholder")}
      </p>
      <p className="admin-dashboard__phase-note">{t("admin.dashboard.phaseNote")}</p>

      <ul className="admin-dashboard__planned">
        <li>
          <span className="admin-dashboard__badge">{t("admin.dashboard.planned")}</span>
          {t("admin.dashboard.verificationQueue")}
        </li>
        <li>
          <span className="admin-dashboard__badge">{t("admin.dashboard.planned")}</span>
          {t("admin.dashboard.liveMap")}
        </li>
      </ul>

      <p className="admin-dashboard__note">{t("admin.dashboard.noFakeControls")}</p>
    </section>
  );
}

export function App({ locale = DEFAULT_LOCALE }: AppProps = {}): ReactElement {
  const t = useMessages(locale);
  return (
    <RtlProvider locale={locale}>
      <div className="admin-shell">
        <header className="admin-shell__header">
          <h1 className="admin-shell__title">{t("admin.title")}</h1>
        </header>
        <main className="admin-shell__main">
          <AdminDashboard />
        </main>
      </div>
    </RtlProvider>
  );
}
