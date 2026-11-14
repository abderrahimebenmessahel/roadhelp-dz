/**
 * Emergency numbers list (Protection Civile, Gendarmerie, Police, SAMU).
 *
 * Two rules from AGENTS.md §6 are enforced by the shape of this component:
 *
 *  1. **The numbers are never hard-coded here.** They arrive as props, sourced from
 *     `GET /v1/emergency-numbers` and mirrored into the offline cache so the list still renders with
 *     no network. The API returns each label in BOTH languages (`labelAr`, `labelFr`) alongside the
 *     deployment's own default, and the caller picks one by the active locale — so this component
 *     holds no Arabic or French string of its own and a new service needs no app release.
 *  2. **The action must survive a dead network.** On a phone, `tel:` is handled by the OS dialer,
 *     not by HTTP. That is why each row is an `<a href={telUrl}>` and not a `<button>` with an
 *     `onClick`: an `href` still opens the dialer when JavaScript is dead, the service worker is
 *     serving a cached shell and the radio is off, which is exactly the state a stranded driver is
 *     in. `onCall` is an *additional* hook for analytics/escalation — it is never the only path.
 */

import type { ReactElement } from "react";

export interface EmergencyNumber {
  /** Already-resolved display label (an i18n key resolved by the caller). */
  readonly label: string;
  /** Digits as the API returns them, e.g. `14` or `1055`. */
  readonly phone: string;
  /** Full `tel:` target, e.g. `tel:14`. */
  readonly telUrl: string;
}

export interface EmergencyNumbersProps {
  readonly numbers: readonly EmergencyNumber[];
  readonly onCall: (phone: string) => void;
}

export function EmergencyNumbers({ numbers, onCall }: EmergencyNumbersProps): ReactElement {
  return (
    <ul className="emergency-numbers">
      {numbers.map((number) => {
        // `label + phone` is the key until the API returns a stable id: the Algerian emergency set
        // has no duplicate label, but two services do share the number 14.
        const key = `${number.label}:${number.phone}`;
        // The accessible name carries both words and digits: a screen-reader user asking "which one
        // of these dials 14?" must be able to hear the answer without leaving the list.
        const accessibleName = `${number.label} ${number.phone}`;
        return (
          <li className="emergency-numbers__item" key={key}>
            <a
              className="emergency-numbers__link"
              href={number.telUrl}
              aria-label={accessibleName}
              onClick={() => onCall(number.phone)}
            >
              <span className="emergency-numbers__label">{number.label}</span>
              <span className="emergency-numbers__phone">{number.phone}</span>
            </a>
          </li>
        );
      })}
    </ul>
  );
}
