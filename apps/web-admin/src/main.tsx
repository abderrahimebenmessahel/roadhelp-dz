/**
 * Admin dashboard entry point.
 *
 * French-first (see src/i18n/messages.ts): the operator surface starts in LTR French, and
 * `RtlProvider` is still mounted because the dashboard has to be able to flip to Arabic for a
 * bilingual reviewer without a second document strategy.
 */

import { StrictMode } from "react";
import { createRoot } from "react-dom/client";

import { App } from "./App";
import "./styles.css";

// Fail loudly instead of rendering nothing: a missing #root means index.html was edited or the script
// ran before the document existed, and an empty page is the worst way to find that out.
const container = document.getElementById("root");
if (container === null) {
  throw new Error("web-admin: #root element is missing from index.html");
}

createRoot(container).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
