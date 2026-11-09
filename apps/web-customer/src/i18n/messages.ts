/**
 * Customer message catalog.
 *
 * Every user-facing string in this app is resolved through here (AGENTS.md §8): Arabic is the
 * primary language and French is secondary. The API returns message *keys* rather than sentences
 * (`@roadhelp/shared` i18n-keys), so this catalog is where those keys become Arabic and French.
 *
 * `MESSAGES` is typed as `Record<Locale, Record<string, string>>` on purpose — an index signature,
 * not a fixed interface. A fixed interface would let the compiler guarantee the keys exist, and then
 * a key the API adds in Phase 3 would silently fail to render instead of failing loudly at the
 * lookup. The lookup throws; the catalog stays open.
 */

import type { Locale } from "@roadhelp/shared";

/** Arabic first: the primary language of the product (AGENTS.md §8). */
export const DEFAULT_LOCALE: Locale = "ar";

export const MESSAGES: Record<Locale, Record<string, string>> = {
  ar: {
    "app.title": "نجدة الطريق",
    "cta.requestHelp": "طلب المساعدة",
    "emergency.title": "أرقام الطوارئ",
    "emergency.protection_civile": "الحماية المدنية",
    "emergency.gendarmerie": "الدرك الوطني",
    "emergency.police": "الشرطة",
    "emergency.samu": "الإسعاف الطبي العاجل",
    "sos.button": "نداء استغاثة",
    "sos.smsBody": "أحتاج إلى مساعدة على الطريق. موقعي: {location}",
    // WHY a second key instead of leaving the placeholder empty: an SMS that ends on "موقعي:" reads
    // as a truncated message. This is the honest pre-geolocation state of the landing shell.
    "sos.locationUnknown": "غير معروف بعد، سأرسل الإحداثيات عند توفّرها",
  },
  fr: {
    "app.title": "RoadHelp DZ",
    "cta.requestHelp": "Demander de l'aide",
    "emergency.title": "Numéros d'urgence",
    "emergency.protection_civile": "Protection civile",
    "emergency.gendarmerie": "Gendarmerie nationale",
    "emergency.police": "Police",
    "emergency.samu": "SAMU",
    "sos.button": "Alerte SOS",
    "sos.smsBody": "J'ai besoin d'aide sur la route. Ma position : {location}",
    "sos.locationUnknown": "inconnue, j'enverrai les coordonnées dès que possible",
  },
};

/** `{placeholder}` values for a message. */
export type MessageValues = Readonly<Record<string, string>>;

export type Translator = (key: string, values?: MessageValues) => string;

const PLACEHOLDER_RE = /\{(\w+)\}/g;

function interpolate(template: string, values: MessageValues): string {
  return template.replace(PLACEHOLDER_RE, (_match, name: string) => {
    const replacement = values[name];
    // A missing value would drop the location out of an SOS message without anyone noticing, so it
    // throws (AGENTS.md §2).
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
      // Fail loudly rather than render the raw key: a driver reading "sos.smsBody" on an SOS button
      // is worse than a visible crash in a place we can fix.
      throw new Error(`Unknown message key "${key}" for locale "${locale}"`);
    }
    return values === undefined ? template : interpolate(template, values);
  };
}

/**
 * Resolve every display string in a component.
 *
 * Named `use*` for symmetry with the React hooks it is used next to, but it holds no state and
 * subscribes to nothing: the catalog is a module constant, so the same call works in a render, in an
 * event handler and in a unit test without a renderer.
 */
export function useMessages(locale: Locale): Translator {
  return createTranslator(locale);
}
