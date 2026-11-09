/**
 * Language switcher.
 *
 * WHY the endonyms are the only hard-coded strings in this component (AGENTS.md §8): every language
 * names itself in its own script, and that name is the same in Arabic and in French. So a catalog
 * entry for "Français" would have to be translated into Arabic as "Français" anyway — writing it
 * once here is the honest version of the same thing, and it is what a bilingual Algerian driver
 * recognises faster than a translated label.
 *
 * The state is exposed through `aria-pressed`, not a `selected` class: a screen reader must be able
 * to say which language is currently active, and a colour change says nothing.
 */

import type { ReactElement } from "react";

import { LOCALES, isRtl } from "@roadhelp/shared";
import type { Locale } from "@roadhelp/shared";

/** Each locale's name for itself. Locale-invariant, so it lives outside the catalogs. */
export const LOCALE_NAMES: Readonly<Record<Locale, string>> = {
  ar: "العربية",
  fr: "Français",
};

export interface LanguageSwitcherProps {
  readonly locale: Locale;
  readonly onLocaleChange: (next: Locale) => void;
}

export function LanguageSwitcher({ locale, onLocaleChange }: LanguageSwitcherProps): ReactElement {
  return (
    <div className="language-switcher">
      {LOCALES.map((candidate) => {
        const isActive = candidate === locale;
        return (
          <button
            className="language-switcher__button"
            // `lang` + `dir` per button so the active-language label is pronounced and laid out by
            // its own rules even while the page direction is still the previous one.
            type="button"
            key={candidate}
            lang={candidate}
            dir={isRtl(candidate) ? "rtl" : "ltr"}
            aria-pressed={isActive}
            onClick={() => onLocaleChange(candidate)}
          >
            {LOCALE_NAMES[candidate]}
          </button>
        );
      })}
    </div>
  );
}
