/**
 * Customer PWA entry point.
 *
 * The locale lives here, one level above the app, and `RtlProvider` is mounted at the document root:
 * `document.documentElement.dir` is a document-level side effect and must be applied before the first
 * paint, which a component deeper in the tree cannot guarantee. Arabic is the initial value — the
 * primary language (AGENTS.md §8) — and `LanguageSwitcher` is the only thing that changes it.
 */

import { StrictMode, useState } from "react";
import { createRoot } from "react-dom/client";
import type { ReactElement } from "react";

import { RtlProvider } from "@roadhelp/ui";
import type { Locale } from "@roadhelp/shared";

import { App } from "./App";
import { DEFAULT_LOCALE } from "./i18n/messages";
import "./styles.css";

function Root(): ReactElement {
  const [locale, setLocale] = useState<Locale>(DEFAULT_LOCALE);
  return (
    <RtlProvider locale={locale}>
      <App locale={locale} onLocaleChange={setLocale} />
    </RtlProvider>
  );
}

// Fail loudly instead of rendering nothing: a missing #root means index.html was edited or the
// script was loaded before the document, and an empty page is the worst way to find out.
const container = document.getElementById("root");
if (container === null) {
  throw new Error("web-customer: #root element is missing from index.html");
}

createRoot(container).render(
  <StrictMode>
    <Root />
  </StrictMode>,
);
