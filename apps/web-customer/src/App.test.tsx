/**
 * Customer app tests.
 *
 * WHAT these assert is the contract of the entry screen, not its markup: the document is Arabic RTL
 * by default, the emergency numbers are reachable as native `tel:` links, the SOS action is a real
 * `sms:` anchor (not a click handler that needs the network), and switching to French flips the whole
 * document to LTR (AGENTS.md §6, §8).
 */

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { useState } from "react";
import type { ReactElement } from "react";

import { RtlProvider } from "@roadhelp/ui";
import type { Locale } from "@roadhelp/shared";

import { App } from "./App";
import { DEFAULT_LOCALE, MESSAGES, useMessages } from "./i18n/messages";

afterEach(() => {
  // `globals: false` means Testing Library does not auto-register cleanup; without this the
  // document element keeps the previous test's language.
  cleanup();
});

const ar = useMessages("ar");
const fr = useMessages("fr");

/**
 * Mirrors `main.tsx`: the locale lives above the app and `RtlProvider` is mounted at the document
 * root. This is the tree that ships, not a test-only composition, so a failure here is a failure a
 * driver would see.
 */
function CustomerApp(): ReactElement {
  const [locale, setLocale] = useState<Locale>(DEFAULT_LOCALE);
  return (
    <RtlProvider locale={locale}>
      <App locale={locale} onLocaleChange={setLocale} />
    </RtlProvider>
  );
}

describe("web-customer landing shell", () => {
  it("renders in Arabic with the document in RTL", () => {
    render(<CustomerApp />);

    expect(document.documentElement.dir).toBe("rtl");
    expect(document.documentElement.lang).toBe("ar");
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe(ar("app.title"));
  });

  it("renders the emergency numbers as tel: links", () => {
    render(<CustomerApp />);

    expect(screen.getAllByRole("listitem")).toHaveLength(4);
    // The accessible name carries the label and the digits, so the same element answers both "call
    // the civil protection" and "what is 1055?".
    const gendarmerie = screen.getByRole("link", {
      name: `${ar("emergency.gendarmerie")} 1055`,
    });
    expect(gendarmerie.getAttribute("href")).toBe("tel:1055");
  });

  it("exposes SOS as a real sms: anchor", () => {
    render(<CustomerApp />);

    const sos = screen.getByRole("link", { name: ar("sos.button") });
    const href = sos.getAttribute("href") ?? "";
    expect(href.startsWith("sms:")).toBe(true);
    // The body is the catalog message with the location substituted, not a literal in the component.
    expect(href).toBe(
      `sms:?body=${encodeURIComponent(ar("sos.smsBody", { location: ar("sos.locationUnknown") }))}`,
    );
  });

  it("switches the document to LTR when French is chosen", () => {
    render(<CustomerApp />);

    fireEvent.click(screen.getByRole("button", { name: "Français" }));

    expect(document.documentElement.dir).toBe("ltr");
    expect(document.documentElement.lang).toBe("fr");
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe(fr("app.title"));
  });

  it("keeps both catalogs complete", () => {
    const arabicKeys = Object.keys(MESSAGES.ar).sort();
    const frenchKeys = Object.keys(MESSAGES.fr).sort();

    expect(frenchKeys).toEqual(arabicKeys);
    expect(arabicKeys).toEqual(
      expect.arrayContaining([
        "app.title",
        "cta.requestHelp",
        "emergency.title",
        "sos.button",
        "sos.smsBody",
      ]),
    );
  });

  it("fails loudly on an unknown message key rather than rendering the key", () => {
    expect(() => ar("does.not.exist")).toThrow(/does\.not\.exist/);
  });
});
