/**
 * Admin dashboard message catalog.
 *
 * French-first: the operator surface of RoadHelp DZ is reviewed by office staff and partners, so
 * French is the primary locale here (the customer app is the Arabic-first one — AGENTS.md §8 covers
 * both). Arabic is present from the first commit because a bilingual reviewer is a normal case in
 * Algeria, and retro-fitting RTL onto a built dashboard is exactly the mistake the customer app
 * avoids.
 */

import type { Locale } from "@roadhelp/shared";

/** French first for the operator surface; the customer app keeps Arabic as its default. */
export const DEFAULT_LOCALE: Locale = "fr";

export const MESSAGES: Record<Locale, Record<string, string>> = {
  fr: {
    "admin.title": "RoadHelp DZ — Administration",
    "admin.dashboard.heading": "Tableau de bord",
    "admin.dashboard.planned": "Prévu pour la Phase 5",
    "admin.dashboard.verificationQueue": "File de vérification des prestataires",
    "admin.dashboard.liveMap": "Carte en direct des prestataires",
    "admin.dashboard.placeholder": "Échafaudage volontaire — aucune action n'est implémentée ici.",
    "admin.dashboard.phaseNote":
      "La file de vérification des prestataires et la carte en direct sont des livrables de la Phase 5 (docs/ROADMAP.md, B-16 et B-17).",
    "admin.dashboard.noFakeControls":
      "Aucun bouton ni lien n'est exposé tant que la fonction n'existe pas : un contrôle inerte serait un stub silencieux, ce que AGENTS.md §2 interdit.",
  },
  ar: {
    "admin.title": "لوحة إدارة RoadHelp DZ",
    "admin.dashboard.heading": "لوحة التحكم",
    "admin.dashboard.planned": "مقرر للمرحلة الخامسة",
    "admin.dashboard.verificationQueue": "قائمة التحقق من مزودي الخدمة",
    "admin.dashboard.liveMap": "خريطة مباشرة لمزودي الخدمة",
    "admin.dashboard.placeholder": "هيكل مبدئي مقصود — لا يوجد أي إجراء منفَّذ هنا.",
    "admin.dashboard.phaseNote":
      "قائمة التحقق من مزودي الخدمة والخريطة المباشرة من مخرجات المرحلة الخامسة (docs/ROADMAP.md، B-16 و B-17).",
    "admin.dashboard.noFakeControls":
      "لا يوجد أي زر أو رابط ما دامت الوظيفة غير موجودة: عنصر تحكم خامل سيكون عنصراً وهمياً صامتاً، وهذا ما تمنعه AGENTS.md §2.",
  },
};

/** `{placeholder}` values for a message. */
export type MessageValues = Readonly<Record<string, string>>;

export type Translator = (key: string, values?: MessageValues) => string;

const PLACEHOLDER_RE = /\{(\w+)\}/g;

function interpolate(template: string, values: MessageValues): string {
  return template.replace(PLACEHOLDER_RE, (_match, name: string) => {
    const replacement = values[name];
    if (replacement === undefined) {
      throw new Error(`Missing value "${name}" for message template "${template}"`);
    }
    return replacement;
  });
}

/** Build a translator for one locale. Pure, so it is safe to call anywhere. */
export function createTranslator(locale: Locale): Translator {
  const catalog = MESSAGES[locale];
  return (key, values) => {
    const template = catalog[key];
    if (template === undefined) {
      throw new Error(`Unknown message key "${key}" for locale "${locale}"`);
    }
    return values === undefined ? template : interpolate(template, values);
  };
}

/**
 * Resolve every display string in a component.
 *
 * Named `use*` for symmetry with the React hooks it sits next to, but it holds no state: the catalog
 * is a module constant, so the same call works in a render, in an event handler and in a unit test
 * without a renderer.
 */
export function useMessages(locale: Locale): Translator {
  return createTranslator(locale);
}
