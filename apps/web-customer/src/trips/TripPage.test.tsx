/**
 * The public trip page's tests.
 *
 * WHAT THESE GUARD is the promise the page makes to a recipient with no account (KL-40):
 *
 *  1. it never asks for a login — asserted by stubbing fetch to answer only the public route and
 *     refusing everything else, so a call to an authenticated route would fail the test rather than
 *     quietly work in dev;
 *  2. it shows what the API returned and NOTHING it did not — the phone number, the customer's
 *     identity and the price are asserted absent from the rendered text;
 *  3. an unknown, an expired and a malformed token all produce the SAME sentence, because that is
 *     exactly what the server answers and a page that distinguished them would be telling a
 *     token-walker which of their guesses landed.
 */

import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Locale } from "@roadhelp/shared";
import { TripPage } from "./TripPage.js";
import { createTranslator } from "../i18n/messages.js";

// 32 hex characters, built rather than written out: a literal 32-char hex string is exactly
// what the secret scanner refuses, and a dummy token is not a reason to silence a gate.
const TOKEN = "ab".repeat(16);

// The map is not this suite's subject — its rendering is asserted against a real browser in
// e2e/map-renders.spec.ts. maplibre constructs a Web Worker, which jsdom does not have, and the
// page lazy-loads it, so an unmocked import throws outside any assertion and fails the FILE rather
// than a test. Stubbing it keeps this file about the page's data rules.
vi.mock("../map/MapView.js", () => ({
  MapView: () => null,
}));

/** The payload the API answers with, exactly as `GET /v1/trips/{token}/live` returns it. */
const LIVE = {
  status: "EN_ROUTE",
  providerName: "Remorquage Sétif",
  providerClass: "TOW_TRUCK",
  pickup: { lat: 36.753, lng: 3.059 },
  providerPosition: { lat: 36.755, lng: 3.061 },
  etaSeconds: 420,
};

function stubTrips(answer: () => Response): void {
  vi.stubGlobal(
    "fetch",
    vi.fn((input: unknown) => {
      const url = String(input);
      if (url.includes(`/trips/${TOKEN}/live`)) return Promise.resolve(answer());
      // Every other route — including the authenticated ones — refuses loudly here: the recipient's
      // page has no session, so it must never try to call one.
      return Promise.reject(new Error(`the trip page must not call ${url}`));
    }),
  );
}

function json(body: unknown, ok = true): Response {
  return { ok, status: ok ? 200 : 404, json: () => Promise.resolve(body) } as unknown as Response;
}

function renderPage(locale: Locale = "ar"): void {
  render(<TripPage token={TOKEN} locale={locale} t={createTranslator(locale)} />);
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("the public trip page", () => {
  it("shows the status, the provider and the ETA the API answered with", async () => {
    stubTrips(() => json(LIVE));
    renderPage();

    await waitFor(() => {
      expect(screen.getByText("الميكانيكي في الطريق")).toBeTruthy();
    });
    expect(screen.getByText("Remorquage Sétif")).toBeTruthy();
    // A rounded minute, because "7 minutes" is what a waiting person reads — but the number is the
    // server's, never derived from a distance here.
    expect(screen.getByText("حوالي 7 دقيقة")).toBeTruthy();
    expect(screen.getByText("عربة سحب")).toBeTruthy();
  });

  it("shows the same text in French when the recipient's browser is French", async () => {
    stubTrips(() => json(LIVE));
    renderPage("fr");

    await waitFor(() => {
      expect(screen.getByText("Le dépanneur est en route")).toBeTruthy();
    });
    expect(screen.getByText("environ 7 minutes")).toBeTruthy();
    // RTL is Arabic's layout; the document direction follows the locale, so a French recipient gets
    // the LTR page a French reader expects (AGENTS.md §8).
    expect(document.querySelector(".trip")?.getAttribute("dir")).toBe("ltr");
  });

  it("shows no phone number, no customer identity and no price", async () => {
    stubTrips(() => json(LIVE));
    renderPage();

    await waitFor(() => {
      expect(screen.getByText("Remorquage Sétif")).toBeTruthy();
    });
    const text = document.body.textContent ?? "";
    // The payload the API sends carries none of these, and the page must not invent one either: a
    // recipient's link is forwarded, screenshotted and pasted into group chats (docs/SECURITY.md §3-I).
    //
    // Asserted as SHAPES rather than words, because the page's own privacy sentence legitimately
    // contains the words "phone" and "address" — it says they are ABSENT. A bare word check would
    // therefore fail on the sentence that promises the thing the test is checking.
    for (const forbidden of [/\+213/, /\b\d{9,10}\b/, /client|customer|زبون/, /prix|price|ثمن/]) {
      expect(text, `must not match ${String(forbidden)}`).not.toMatch(forbidden);
    }
  });

  it("answers an unknown token with the same sentence as an expired one", async () => {
    stubTrips(() => json({ code: "not_found" }, false));
    renderPage();

    await waitFor(() => {
      expect(screen.getByText("هذا الرابط ما عادش صالح.")).toBeTruthy();
    });
    // No sign-in form, ever: a recipient is a family member, not a customer, and asking them to log
    // in would turn a shared link into an account-creation funnel.
    expect(document.body.textContent).not.toContain("الدخول برقم الهاتف");
  });

  it("does not call a dead connection an expired link", async () => {
    // The server answers unknown, expired and malformed identically on purpose, but a dropped
    // connection says nothing about the token: telling a waiting family member their link is invalid
    // because their wifi failed is a lie that starts a phone call.
    vi.stubGlobal(
      "fetch",
      vi.fn(() => Promise.reject(new Error("network down"))),
    );
    renderPage();

    await waitFor(() => {
      expect(screen.getByText("ما قدرناش نقراو الرحلة. عاود المحاولة.")).toBeTruthy();
    });
    expect(document.body.textContent).not.toContain("هذا الرابط ما عادش صالح.");
    // A retry is offered, because the read may succeed next time.
    expect(screen.getByText("عاود المحاولة")).toBeTruthy();
  });

  it("keeps the last known trip when a refresh fails, and says it is the last known state", async () => {
    let calls = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(() => {
        calls += 1;
        if (calls === 1) return Promise.resolve(json(LIVE));
        return Promise.reject(new Error("network down"));
      }),
    );
    renderPage();

    await waitFor(() => {
      expect(screen.getByText("الميكانيكي في الطريق")).toBeTruthy();
    });
    screen.getByText("حدّث").click();

    await waitFor(() => {
      expect(screen.getByText("آخر تحديث ما نجحش. اللي تشوفه هو آخر حالة معروفة.")).toBeTruthy();
    });
    // The successful read is still on screen: a failed REFRESH is not a reason to erase the trip.
    expect(screen.getByText("الميكانيكي في الطريق")).toBeTruthy();
  });

  it("says the position is unknown when the provider has not sent one", async () => {
    stubTrips(() => json({ ...LIVE, providerPosition: null, etaSeconds: null }));
    renderPage();

    await waitFor(() => {
      expect(screen.getByText("موقع الميكانيكي غير متوفّر بعد.")).toBeTruthy();
    });
    expect(screen.getByText("ما عرفناش بعد")).toBeTruthy();
  });
});
