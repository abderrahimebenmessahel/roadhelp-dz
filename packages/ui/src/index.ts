/**
 * @roadhelp/ui — the shared React primitives of RoadHelp DZ.
 *
 * Same constraint as `@roadhelp/shared` (ADR-0008, AGENTS.md §5): no I/O, no network client, no
 * design tokens imported from a CSS framework. Components here take data as props so that the
 * customer PWA, the admin dashboard and the provider app can render the same emergency list and the
 * same locale switcher without duplicating the a11y work.
 */

export { EmergencyNumbers } from "./EmergencyNumbers.js";
export type { EmergencyNumber, EmergencyNumbersProps } from "./EmergencyNumbers.js";

export { LanguageSwitcher, LOCALE_NAMES } from "./LanguageSwitcher.js";
export type { LanguageSwitcherProps } from "./LanguageSwitcher.js";

export { RtlProvider, useRtl } from "./RtlProvider.js";
export type { Direction, RtlContextValue, RtlProviderProps } from "./RtlProvider.js";
