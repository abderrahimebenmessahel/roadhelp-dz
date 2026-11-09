/**
 * Customer landing shell.
 *
 * WHAT this is: the Arabic-first entry screen a driver lands on — SOS, request help, emergency
 * numbers. WHAT this is not: the request flow. The problem-type diagnostic, the price-before-confirm
 * step, live tracking and the offline queue are Phase 3 deliverables (docs/ROADMAP.md B-13) and this
 * file deliberately contains only the pieces that have to exist before any of them.
 */

import type { ReactElement } from "react";

import { EmergencyNumbers, LanguageSwitcher } from "@roadhelp/ui";
import type { EmergencyNumber } from "@roadhelp/ui";
import type { Locale } from "@roadhelp/shared";

import { useMessages } from "./i18n/messages";

export interface AppProps {
  readonly locale: Locale;
  readonly onLocaleChange: (next: Locale) => void;
}

/**
 * Where emergency numbers come from.
 *
 * AGENTS.md §6 says they are configurable, fetched from `GET /v1/emergency-numbers`, and mirrored
 * into the offline cache so the list still renders with no network. The API client and the offline
 * queue are Phase 3 (B-13); until they land this app has no way to fetch anything, so the fallback
 * below holds the numbers in exactly the shape the endpoint returns. Only the *digits* live here —
 * the labels still come from the catalog — and Phase 3 swaps this array for the cached response
 * without touching the component.
 */
/** Algeria's Protection Civile: the number the SOS dial link reaches first. */
const SOS_CALL_NUMBER = "14";

const EMERGENCY_FALLBACK: readonly { readonly messageKey: string; readonly phone: string }[] = [
  { messageKey: "emergency.protection_civile", phone: SOS_CALL_NUMBER },
  { messageKey: "emergency.gendarmerie", phone: "1055" },
  { messageKey: "emergency.police", phone: "17" },
  { messageKey: "emergency.samu", phone: "14" },
];

interface SosButtonProps {
  readonly label: string;
  readonly smsBody: string;
  readonly callNumber: string;
  readonly callUrl: string;
}

/**
 * The SOS action.
 *
 * WHY two anchors and not one button (AGENTS.md §6): SOS has to work with no network. `sms:` and
 * `tel:` are handled by the phone's OS, so both links keep working with the radio off, with the
 * service worker serving a cached shell, and with JavaScript dead — which is the state a stranded
 * driver is actually in. An `onClick` handler would need the app alive AND the page script loaded;
 * it is not a fallback, it is an additional path.
 *
 * The SMS body is built from the `sos.smsBody` catalog message and never from a literal here, so the
 * Arabic and French wording can change without touching this file.
 */
function SosButton({ label, smsBody, callNumber, callUrl }: SosButtonProps): ReactElement {
  const smsUrl = `sms:?body=${encodeURIComponent(smsBody)}`;
  return (
    <div className="sos">
      <a className="sos__button" href={smsUrl}>
        {label}
      </a>
      {/* The accessible name repeats the action and the digits, the same convention the emergency
          list uses, so a screen reader announces "SOS 14" rather than a bare "14". */}
      <a className="sos__call" href={callUrl} aria-label={`${label} ${callNumber}`}>
        {callNumber}
      </a>
    </div>
  );
}

/**
 * `onCall` records an SOS escalation for the trust & safety pipeline.
 *
 * The event queue is Phase 5 and the offline write queue is Phase 3 (docs/ROADMAP.md B-13, B-17), so
 * there is nowhere to send the event yet. It is therefore dropped *loudly* — a console warning — and
 * never silently swallowed: the dial itself still works because it is a native `tel:` link that never
 * depended on this handler.
 */
function reportEmergencyCall(phone: string): void {
  console.warn(`[web-customer] emergency call escalation not recorded yet (phone: ${phone})`);
}

export function App({ locale, onLocaleChange }: AppProps): ReactElement {
  const t = useMessages(locale);

  // Labels come from the catalog, digits from the fallback above: the list stays fully translatable.
  const numbers: readonly EmergencyNumber[] = EMERGENCY_FALLBACK.map((entry) => ({
    label: t(entry.messageKey),
    phone: entry.phone,
    telUrl: `tel:${entry.phone}`,
  }));

  // The location a stranded driver can share with an SMS. Phase 3 replaces this constant with the
  // last `navigator.geolocation` reading (and the manual-pin fallback for the no-GPS case); until
  // then the SMS says so rather than inventing a position.
  const location = t("sos.locationUnknown");

  return (
    <div className="landing">
      <header className="landing__header">
        <h1 className="landing__title">{t("app.title")}</h1>
        <LanguageSwitcher locale={locale} onLocaleChange={onLocaleChange} />
      </header>

      <main className="landing__main">
        <SosButton
          label={t("sos.button")}
          smsBody={t("sos.smsBody", { location })}
          callNumber={SOS_CALL_NUMBER}
          callUrl={`tel:${SOS_CALL_NUMBER}`}
        />

        <a className="landing__cta" href="#request">
          {t("cta.requestHelp")}
        </a>

        <section className="landing__emergency" aria-labelledby="emergency-title">
          <h2 className="landing__emergency-title" id="emergency-title">
            {t("emergency.title")}
          </h2>
          <EmergencyNumbers numbers={numbers} onCall={reportEmergencyCall} />
        </section>
      </main>
    </div>
  );
}
