/**
 * Admin shell tests.
 *
 * WHAT these assert is the honesty of the scaffold: the placeholder notice is rendered and visible,
 * the document is French LTR, and — most importantly — the shell does not pretend to be a finished
 * dashboard. A button or a link that did nothing would be exactly the silent stub AGENTS.md §2
 * forbids, so the test fails if one ever appears.
 */

import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { App } from "./App";
import { DEFAULT_LOCALE, MESSAGES, useMessages } from "./i18n/messages";

afterEach(() => {
  // `globals: false` means Testing Library does not auto-register cleanup; without this the document
  // element keeps the previous test's language.
  cleanup();
});

describe("web-admin shell", () => {
  it("opens in French with the document in LTR", () => {
    render(<App />);

    expect(DEFAULT_LOCALE).toBe("fr");
    expect(document.documentElement.lang).toBe("fr");
    expect(document.documentElement.dir).toBe("ltr");
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe(
      useMessages("fr")("admin.title"),
    );
  });

  it("renders the dashboard placeholder notice", () => {
    render(<App />);

    const notice = screen.getByRole("note");
    expect(notice.textContent).toContain(useMessages("fr")("admin.dashboard.placeholder"));
    // The notice must name the phase, not just say "coming soon".
    expect(screen.getByRole("heading", { level: 2 }).textContent).toBe(
      useMessages("fr")("admin.dashboard.heading"),
    );
  });

  it("does not present the dashboard as complete", () => {
    render(<App />);

    // The Phase 5 features are listed as *planned text*, never as controls: no button, no link, no
    // form. An inert control over an unbuilt feature is precisely the silent stub this scaffold
    // refuses to ship.
    expect(screen.queryAllByRole("button")).toHaveLength(0);
    expect(screen.queryAllByRole("link")).toHaveLength(0);
    expect(screen.queryAllByRole("textbox")).toHaveLength(0);

    const fr = useMessages("fr");
    expect(screen.getByText(fr("admin.dashboard.verificationQueue"))).toBeTruthy();
    expect(screen.getByText(fr("admin.dashboard.liveMap"))).toBeTruthy();
    // Both sit under the "Phase 5" badge rather than under an action.
    const planned = screen.getAllByText(fr("admin.dashboard.planned"));
    expect(planned).toHaveLength(2);
  });

  it("keeps the French and Arabic catalogs aligned", () => {
    expect(Object.keys(MESSAGES.fr).sort()).toEqual(Object.keys(MESSAGES.ar).sort());
  });
});
