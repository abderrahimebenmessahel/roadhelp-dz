/**
 * Locale direction context.
 *
 * WHY this exists (AGENTS.md §8): Arabic is the primary language of RoadHelp DZ and it is written
 * right-to-left, so RTL is the *default* layout of every screen in this product — not a locale
 * flavour bolted on afterwards. French is secondary and renders left-to-right. The direction is a
 * document-level concern (`document.documentElement.dir`) because CSS logical properties, native
 * form controls and text selection all follow it; a component-level `dir` attribute would leave the
 * scrollbar, the caret and the page reading order untouched.
 *
 * The provider is deliberately the only place in the UI package that touches `document`: callers
 * hand it a locale, it owns the side effect.
 */

import { createContext, useContext, useEffect, useMemo } from "react";
import type { ReactElement, ReactNode } from "react";

import { isRtl } from "@roadhelp/shared";
import type { Locale } from "@roadhelp/shared";

/** Text direction derived from the locale. */
export type Direction = "rtl" | "ltr";

export interface RtlContextValue {
  readonly locale: Locale;
  readonly dir: Direction;
}

const RtlContext = createContext<RtlContextValue | null>(null);

export interface RtlProviderProps {
  /** Defaults to Arabic: the primary language of the product (AGENTS.md §8). */
  readonly locale?: Locale;
  readonly children?: ReactNode;
}

export function RtlProvider({ locale = "ar", children }: RtlProviderProps): ReactElement {
  const value = useMemo<RtlContextValue>(
    () => ({ locale, dir: isRtl(locale) ? "rtl" : "ltr" }),
    [locale],
  );

  // The document element is set here rather than during render so that React stays the single
  // writer of the tree; a server or a test renderer without a DOM simply skips the effect.
  useEffect(() => {
    const root = document.documentElement;
    root.dir = value.dir;
    root.lang = value.locale;
  }, [value]);

  return <RtlContext.Provider value={value}>{children}</RtlContext.Provider>;
}

/**
 * Read the active locale and its direction.
 *
 * Throws when used outside `RtlProvider` instead of silently assuming LTR: a screen that renders
 * Arabic text inside an LTR document is a layout bug, and it must be loud (AGENTS.md §2).
 */
export function useRtl(): RtlContextValue {
  const context = useContext(RtlContext);
  if (context === null) {
    throw new Error("useRtl must be used inside <RtlProvider>");
  }
  return context;
}
