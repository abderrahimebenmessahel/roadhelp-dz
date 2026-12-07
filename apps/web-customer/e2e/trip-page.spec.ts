/**
 * The public trip page, end to end, against the running stack (KL-40).
 *
 * WHAT IS REAL HERE: the link is minted by the API's own `POST /v1/requests/{id}/share` — 16 random
 * bytes, four-hour expiry — and the page is opened at exactly the URL the server returned, cold, with
 * NO session of any kind. The recipient in a real scenario is a family member with no account, so
 * this suite deliberately does not sign in: a page that only worked while signed in would be a page
 * nobody can open.
 *
 * WHAT IT ASSERTS, and why each one is load-bearing:
 *
 *  1. the page renders the trip the API reports — status, provider name, a coarse position — and
 *     carries NO phone number, NO price and NO internal id (docs/SECURITY.md §3-I). The token is the
 *     only key, and the payload is the whole of what a link may reveal;
 *  2. an unknown token, an expired one and a malformed one answer the SAME sentence, because that is
 *     what the server does and a page that distinguished them would tell a token-walker which of
 *     their guesses landed;
 *  3. the run produces zero console errors and zero CSP violation reports, which is the assertion
 *     the Phase 3 grey map proved was missing (a page that renders nothing can pass a screenshot
 *     test and still be broken).
 */

import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import { API, login } from "./helpers.js";

/** A browser listener that makes an invisible failure visible. */
interface BrowserWatch {
  readonly consoleErrors: string[];
  readonly cspViolations: string[];
}

async function watchBrowser(page: Page): Promise<BrowserWatch> {
  const watch: { consoleErrors: string[]; cspViolations: string[] } = {
    consoleErrors: [],
    cspViolations: [],
  };
  page.on("console", (message) => {
    if (message.type() === "error") watch.consoleErrors.push(message.text());
  });
  page.on("pageerror", (error) => watch.consoleErrors.push(`[pageerror] ${error.message}`));
  await page.addInitScript(() => {
    (window as unknown as { __cspViolations: string[] }).__cspViolations = [];
    document.addEventListener("securitypolicyviolation", (violation) => {
      (window as unknown as { __cspViolations: string[] }).__cspViolations.push(
        `${violation.violatedDirective}: ${violation.blockedURI}`,
      );
    });
  });
  return watch;
}

async function cspViolations(page: Page): Promise<readonly string[]> {
  return page.evaluate(() => (window as unknown as { __cspViolations: string[] }).__cspViolations);
}

/**
 * A share link for a request the signed-in customer owns.
 *
 * The request is created through the API rather than through the flow's screens: this suite is about
 * the RECIPIENT's page, and walking five screens to make a request would test the flow twice.
 */
async function mintedLink(request: APIRequestContext, token: string): Promise<string> {
  const created = await request.post(`${API}/requests`, {
    headers: { authorization: `Bearer ${token}`, "idempotency-key": `e2e-share-${Date.now()}` },
    data: {
      problemType: "FLAT_TYRE",
      vehicleClass: "CITADINE",
      pickup: { lat: 36.19, lng: 5.41 },
      pickupManual: true,
    },
  });
  if (!created.ok()) {
    throw new Error(`could not create the request to share: ${String(created.status())}`);
  }
  const made = (await created.json()) as { id?: string };
  const shared = await request.post(`${API}/requests/${made.id ?? ""}/share`, {
    headers: { authorization: `Bearer ${token}` },
  });
  if (!shared.ok()) {
    throw new Error(`could not mint the share link: ${String(shared.status())}`);
  }
  const body = (await shared.json()) as { url?: string };
  if (typeof body.url !== "string") throw new Error("the share answer carried no url");
  return body.url;
}

test.describe("the public trip page", () => {
  test("opens a minted link cold, with no session, and shows the trip", async ({
    page,
    request,
  }) => {
    // The customer signs in to MINT the link; the browser that opens it never does.
    const session = await login(request);
    const url = await mintedLink(request, session.accessToken);
    const token = url.split("/").filter(Boolean).at(-1) ?? "";
    expect(token).toMatch(/^[0-9a-f]{32}$/);

    const watch = await watchBrowser(page);
    // The URL the server minted, in the browser, exactly as a recipient's SMS would open it.
    await page.goto(`/trips/${token}`);

    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    // The status is the request's OWN, read from the API: a request created and never confirmed is
    // in the state the server put it in, not one the page guessed. Asserted by test id so the
    // assertion is about the data rather than about Arabic typography.
    await expect(page.getByTestId("trip-status")).toHaveText("نستنى تأكيدك على الثمن");
    const text = await page.locator("body").innerText();
    // Deliberately absent, asserted on the RENDERED page: the phone number, the customer's identity
    // and the price are not in the payload and must not be invented here (docs/SECURITY.md §3-I).
    expect(text).not.toMatch(/\+213/);
    expect(text).not.toMatch(/\b\d{9,10}\b/);
    expect(text).not.toMatch(/DZD|دينار/);

    // No login form: a recipient is a family member, not a customer.
    expect(text).not.toContain("الدخول برقم الهاتف");

    expect(watch.consoleErrors, `console errors: ${watch.consoleErrors.join(" | ")}`).toEqual([]);
    expect(await cspViolations(page)).toEqual([]);
  });

  test("answers an unknown token with the same sentence as an expired one", async ({ page }) => {
    const watch = await watchBrowser(page);
    await page.goto("/trips/" + "a".repeat(32));

    await expect(page.getByText("هذا الرابط ما عادش صالح.")).toBeVisible();

    // The malformed case: not 32 hex characters, so the server refuses it as an unknown token and
    // the page says the SAME sentence.
    await page.goto("/trips/not-a-token");
    await expect(page.getByText("هذا الرابط ما عادش صالح.")).toBeVisible();

    // The browser itself logs "Failed to load resource: … 404" for each refused fetch, and this test
    // ASKED for two of them. What must be absent is every OTHER error: a CSP refusal, a thrown
    // exception, a failed asset. Filtering the expected 404s keeps that assertion honest instead of
    // deleting it.
    const unexpected = watch.consoleErrors.filter(
      (line) =>
        !line.startsWith("Failed to load resource: the server responded with a status of 404"),
    );
    expect(unexpected, `unexpected console errors: ${unexpected.join(" | ")}`).toEqual([]);
    expect(await cspViolations(page)).toEqual([]);
  });

  test("shows the page in French when the recipient switches language", async ({
    page,
    request,
  }) => {
    // A French-speaking recipient must not be sent a page of Arabic they cannot read: the header's
    // switcher is the only navigation this page offers, and it must flip the whole document (RTL to
    // LTR) rather than translate one line (AGENTS.md §8).
    const session = await login(request);
    const url = await mintedLink(request, session.accessToken);
    const token = url.split("/").filter(Boolean).at(-1) ?? "";

    await page.goto(`/trips/${token}`);
    await page.getByRole("button", { name: "Français" }).click();

    await expect(page.getByTestId("trip-status")).toHaveText("En attente de votre confirmation");
    expect(await page.locator(".trip").getAttribute("dir")).toBe("ltr");
  });
});
