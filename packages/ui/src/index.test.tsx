/**
 * Component tests for the shared UI primitives.
 *
 * These cover the three behaviours that are product requirements rather than implementation
 * details (AGENTS.md §6, §8): the document direction follows the locale, the emergency numbers are
 * reachable as native `tel:` links with an accessible name that says which service dials which
 * number, and the active language is exposed to assistive technology.
 */

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ReactElement } from "react";

import { EmergencyNumbers, LanguageSwitcher, LOCALE_NAMES, RtlProvider, useRtl } from "./index.js";
import type { EmergencyNumber } from "./index.js";

afterEach(() => {
  // `globals: false` means Testing Library does not auto-register its cleanup, so this is manual:
  // without it a leftover tree keeps `document.documentElement` in the previous test's locale.
  cleanup();
});

const NUMBERS: readonly EmergencyNumber[] = [
  { label: "Protection Civile", phone: "14", telUrl: "tel:14" },
  { label: "Gendarmerie Nationale", phone: "1055", telUrl: "tel:1055" },
  { label: "Police", phone: "17", telUrl: "tel:17" },
  { label: "SAMU", phone: "14", telUrl: "tel:14" },
];

describe("RtlProvider", () => {
  it("applies Arabic as the default locale and sets RTL on the document", () => {
    render(
      <RtlProvider>
        <span>child</span>
      </RtlProvider>,
    );

    expect(document.documentElement.dir).toBe("rtl");
    expect(document.documentElement.lang).toBe("ar");
  });

  it("switches the document to LTR for French", () => {
    render(
      <RtlProvider locale="fr">
        <span>enfant</span>
      </RtlProvider>,
    );

    expect(document.documentElement.dir).toBe("ltr");
    expect(document.documentElement.lang).toBe("fr");
  });

  it("exposes the locale and direction to descendants", () => {
    function Probe(): ReactElement {
      const { locale, dir } = useRtl();
      return (
        <span data-testid="probe">
          {locale}/{dir}
        </span>
      );
    }

    render(
      <RtlProvider locale="fr">
        <Probe />
      </RtlProvider>,
    );

    expect(screen.getByTestId("probe").textContent).toBe("fr/ltr");
  });

  it("fails loudly when used outside the provider", () => {
    function Orphan(): ReactElement {
      useRtl();
      return <span />;
    }

    // An Arabic screen silently rendered inside an LTR document is a layout bug, so the hook throws
    // instead of defaulting (AGENTS.md §2).
    expect(() => render(<Orphan />)).toThrow("useRtl must be used inside <RtlProvider>");
  });
});

describe("EmergencyNumbers", () => {
  it("renders one native tel: link per number", () => {
    render(<EmergencyNumbers numbers={NUMBERS} onCall={() => undefined} />);

    expect(screen.getAllByRole("listitem")).toHaveLength(NUMBERS.length);

    const links = screen.getAllByRole("link");
    expect(links.map((link) => link.getAttribute("href"))).toEqual([
      "tel:14",
      "tel:1055",
      "tel:17",
      "tel:14",
    ]);
  });

  it("names both the service and the number in the accessible name", () => {
    render(<EmergencyNumbers numbers={NUMBERS} onCall={() => undefined} />);

    // A driver asking a voice assistant "call Protection Civile" must match this element, and one
    // asking "which number is 1055?" must be able to hear the digits.
    expect(
      screen.getByRole("link", { name: "Protection Civile 14" }).getAttribute("aria-label"),
    ).toBe("Protection Civile 14");
    expect(
      screen.getByRole("link", { name: "Gendarmerie Nationale 1055" }).getAttribute("href"),
    ).toBe("tel:1055");
    expect(screen.getByRole("link", { name: "Police 17" }).getAttribute("href")).toBe("tel:17");
  });

  it("renders Arabic labels resolved by the caller, with no built-in display text", () => {
    const arabic: readonly EmergencyNumber[] = [
      { label: "الحماية المدنية", phone: "14", telUrl: "tel:14" },
      { label: "الدرك الوطني", phone: "1055", telUrl: "tel:1055" },
    ];
    render(<EmergencyNumbers numbers={arabic} onCall={() => undefined} />);

    const gendarmerie = screen.getByRole("link", { name: "الدرك الوطني 1055" });
    expect(gendarmerie.getAttribute("href")).toBe("tel:1055");
    expect(gendarmerie.textContent).toContain("1055");
  });

  it("reports the dialled number to the caller", () => {
    const onCall = vi.fn<(phone: string) => void>();
    render(<EmergencyNumbers numbers={NUMBERS} onCall={onCall} />);

    fireEvent.click(screen.getByRole("link", { name: "Gendarmerie Nationale 1055" }));

    expect(onCall).toHaveBeenCalledTimes(1);
    expect(onCall).toHaveBeenCalledWith("1055");
  });
});

describe("LanguageSwitcher", () => {
  it("marks the active locale with aria-pressed", () => {
    render(<LanguageSwitcher locale="ar" onLocaleChange={() => undefined} />);

    expect(screen.getByRole("button", { name: LOCALE_NAMES.ar }).getAttribute("aria-pressed")).toBe(
      "true",
    );
    expect(screen.getByRole("button", { name: LOCALE_NAMES.fr }).getAttribute("aria-pressed")).toBe(
      "false",
    );
  });

  it("labels each button in the locale's own name", () => {
    render(<LanguageSwitcher locale="fr" onLocaleChange={() => undefined} />);

    // The Arabic name for Arabic, the French name for French: the switcher is usable by someone who
    // cannot read the currently active language, which is exactly the person who needs it.
    expect(screen.getByRole("button", { name: "العربية" }).textContent).toBe("العربية");
    expect(screen.getByRole("button", { name: "Français" }).textContent).toBe("Français");
  });

  it("reports the requested locale", () => {
    const onLocaleChange = vi.fn<(locale: string) => void>();
    render(<LanguageSwitcher locale="ar" onLocaleChange={onLocaleChange} />);

    fireEvent.click(screen.getByRole("button", { name: LOCALE_NAMES.fr }));

    expect(onLocaleChange).toHaveBeenCalledTimes(1);
    expect(onLocaleChange).toHaveBeenCalledWith("fr");
  });
});
