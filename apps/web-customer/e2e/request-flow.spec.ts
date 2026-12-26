/**
 * The Phase 3 acceptance flow, end to end, against the running stack:
 *
 *   request → offer accepted → tracking → completion → rating
 *
 * in Arabic (RTL) and in French.
 *
 * WHAT IS REAL HERE: the app is the built bundle served by `vite preview`, the API is the compose
 * `api` container, the dispatch engine is the real one (PostGIS candidates, offers with the
 * ADR-0015 lock order), and the tiles come from the tileserver. Only the provider's side of the race
 * is driven by the test — through the same HTTP routes the provider app will call (`POST
 * /v1/offers/{id}/accept`, `POST /v1/providers/me/jobs/{id}/status`, `POST /v1/providers/me/location`).
 *
 * The price the driver confirms is read from the API's own response and asserted against what the
 * screen shows, so a client-computed number fails this test (AGENTS.md §6).
 *
 * The provider is not invented: `eligibleProvider` reads one out of the stack's database, with the
 * same VERIFIED/online/capability/no-open-offer filters dispatch itself applies. A test with an
 * arbitrary provider would pass against a stack that would never match them.
 */

import { expect, test, type APIRequestContext } from "@playwright/test";
import { AxeBuilder } from "@axe-core/playwright";
import {
  API,
  eligibleProvider,
  login,
  loginWithPhone,
  providersHoldingJobs,
  releaseStaleJobs,
  resetBudgets,
  signIn,
  type EligibleProvider,
} from "./helpers.js";

/** How far the driver's pin sits from the provider: near enough to be matched, far enough to be a trip. */
const PIN_OFFSET = 0.015;

test.beforeAll(() => {
  // The anti-abuse budgets the suite would otherwise spend are emptied once, before any login: the
  // OTP per-IP bucket, the seeded provider's per-number bucket, and the per-caller dispatch budgets
  // (docs/SECURITY.md §3). A suite that fails once it has spent a real control's budget is not a
  // suite; a limiter switched off for it would be dishonest.
  resetBudgets();
});

test.beforeEach(async ({ request }) => {
  // And again between tests: the dispatch create route allows ten requests a minute per caller, and
  // two are made per flow test, so a run of the whole file needs the bucket emptied as it goes.
  resetBudgets();

  // Free whatever the previous test tied up, before this one needs a provider.
  //
  // A request this suite creates and never finishes gets an offer, and a provider holding that offer
  // is then ineligible for the next round — dispatch's own rule (ADR-0015: a provider can only be in
  // one place). Without this, a test that merely walks the flow and never cancels would leave the
  // single CITADINE tyre provider in the launch region occupied, and the next test would fail with
  // "no online provider exists": a failure that reads as the seed and is actually the previous
  // test's litter.
  //
  // The check is one free SQL read, and the cleanup only logs in when there is something to free.
  for (const phone of providersHoldingJobs()) {
    const freed = await releaseStaleJobs(request, phone);
    if (freed > 0) {
      process.stdout.write(`freed ${String(freed)} job(s)/offer(s) held by ${phone}\n`);
    }
  }
});

/** The pickup the test places: just beside the provider it is about to dispatch to. */
function pinNear(provider: EligibleProvider): { lat: string; lng: string } {
  return {
    lat: (provider.lat + PIN_OFFSET).toFixed(3),
    lng: (provider.lng + PIN_OFFSET).toFixed(3),
  };
}

/** The offer dispatch made for this request, waited for because a round runs in the worker. */
async function waitForOffer(
  request: APIRequestContext,
  providerToken: string,
  requestId: string,
): Promise<string> {
  let offerId: string | undefined;
  await expect(async () => {
    const offers = await request.get(`${API}/providers/me/offers`, {
      headers: { authorization: `Bearer ${providerToken}` },
    });
    expect(offers.ok()).toBeTruthy();
    const body = (await offers.json()) as {
      offers?: { offerId?: string; requestId?: string; etaSeconds?: number | null }[];
    };
    offerId = (body.offers ?? []).find((offer) => offer.requestId === requestId)?.offerId;
    expect(offerId, "the provider was not offered this request").toBeTruthy();
  }).toPass({ timeout: 60_000, intervals: [1000, 2000, 3000] });
  return offerId ?? "";
}

/**
 * The provider answers at the reference price and waits for the customer.
 *
 * ADR-0017: this is NOT an acceptance. The customer selects the proposal in the UI; only then does
 * the provider hold the job. The returned proposal id is the one the browser clicks.
 */
async function answerAtReference(
  request: APIRequestContext,
  providerToken: string,
  offerId: string,
): Promise<string> {
  const answered = await request.post(`${API}/offers/${offerId}/accept-reference`, {
    headers: { authorization: `Bearer ${providerToken}` },
  });
  expect(
    answered.ok(),
    `the provider could not answer its own offer: ${await answered.text()}`,
  ).toBeTruthy();
  const body = (await answered.json()) as { proposal?: { proposalId?: string } };
  const proposalId = body.proposal?.proposalId ?? "";
  expect(proposalId, "the API did not return the proposal it created").not.toBe("");
  return proposalId;
}

/** Publish the provider's position after the customer selected them. */
async function publishPosition(
  request: APIRequestContext,
  providerToken: string,
  requestId: string,
  provider: EligibleProvider,
): Promise<void> {
  // The route's own throttle is one update per provider per five seconds, so the suite waits for the
  // window rather than reading a truthful 429 as a failure.
  await new Promise((resolve) => setTimeout(resolve, 5_500));
  const moved = await request.post(`${API}/providers/me/location`, {
    headers: { authorization: `Bearer ${providerToken}` },
    data: { lat: provider.lat, lng: provider.lng },
  });
  expect(
    moved.ok(),
    `the provider could not publish a position: ${await moved.text()}`,
  ).toBeTruthy();
  const position = (await moved.json()) as { broadcastingTo?: unknown };
  expect(position.broadcastingTo, "the position was not routed to the request's room").toBe(
    requestId,
  );
}

/**
 * Finish the job, one LEGAL transition at a time, each announced to the customer's room.
 *
 * The order is the state machine's (packages/shared/src/request-state-machine.ts): EN_ROUTE →
 * ARRIVED → IN_PROGRESS → DONE. A jump would be refused by the same table the API enforces.
 */
async function finishJob(
  request: APIRequestContext,
  providerToken: string,
  requestId: string,
  pickup: { lat: string; lng: string },
): Promise<void> {
  const steps = ["EN_ROUTE", "ARRIVED", "IN_PROGRESS", "DONE"] as const;
  for (const status of steps) {
    // The server checks ARRIVED against the provider's last reported position (150 m). The provider
    // published its own base in acceptJob, two kilometres from this pin, so it has to drive there
    // first — the same move a phone makes between the two taps. The location route throttles one
    // update per five seconds, so the suite waits for that window rather than reading a 429.
    if (status === "ARRIVED") {
      await new Promise((resolve) => setTimeout(resolve, 5_500));
      const moved = await request.post(`${API}/providers/me/location`, {
        headers: { authorization: `Bearer ${providerToken}` },
        data: { lat: Number(pickup.lat), lng: Number(pickup.lng) },
      });
      expect(
        moved.ok(),
        `the provider could not publish its position at the pickup: ${await moved.text()}`,
      ).toBeTruthy();
    }
    const step = await request.post(`${API}/providers/me/jobs/${requestId}/status`, {
      headers: { authorization: `Bearer ${providerToken}` },
      data: { status },
    });
    expect(
      step.ok(),
      `the provider could not move the job to ${status}: ${await step.text()}`,
    ).toBeTruthy();
  }
}

test.describe("the request flow", () => {
  test("a driver can create a request, see the server's price, and confirm it", async ({
    page,
  }) => {
    const session = await login(page.request);
    await signIn(page, session);
    await page.goto("/");

    await expect(page.getByRole("heading", { level: 1 })).toContainText("نجدة الطريق");

    await page.getByRole("button", { name: "عجلة مسطّحة" }).click();
    await page.getByRole("button", { name: "سيارة صغيرة" }).click();

    // The location step: a manual pin works without GPS permission, and after it the screen shows
    // the coordinates it accepted.
    await expect(page.getByTestId("map")).toBeVisible();
    await page.getByLabel("أو كتب الإحداثيات يدوياً").fill("36.190, 5.410");
    await page.getByRole("button", { name: "استعمل هاذ الإحداثيات" }).click();
    await expect(page.getByTestId("pickup")).toBeVisible();
    await page.getByRole("button", { name: "الخطوة التالية" }).click();

    await page.getByRole("button", { name: "بلا وجهة (نصلحو هنا)" }).click();
    await page.getByRole("button", { name: "الخطوة التالية" }).click();

    const price = await page.getByTestId("price").innerText();
    expect(price.length).toBeGreaterThan(0);
    expect(price).toContain("DZD");

    await page.getByRole("button", { name: "وافقنا، نبعثوا لميكانيكي" }).click();

    // The reference is frozen, but the job is not dispatched yet: the customer is choosing a driver's
    // proposal. Seeing the proposals screen (and its waiting message) is the contract.
    await expect(page.getByTestId("proposals")).toBeVisible();
    await expect(page.getByTestId("proposal-waiting")).toBeVisible();
    await expect(page.getByTestId("proposal-reference")).toContainText("DZD");
  });

  test("the price comes from the API, not from the client", async ({ page, request }) => {
    // The SAME account for both halves: the browser is signed in as the customer whose token the
    // API call below uses, so the number compared is the server's answer for one driver's request.
    const session = await login(request);
    await signIn(page, session);

    // What the client displays must be what the server computed for the same input.
    const direct = await request.post(`${API}/requests`, {
      headers: {
        authorization: `Bearer ${session.accessToken}`,
        "idempotency-key": `e2e-price-${Date.now()}`,
      },
      data: {
        problemType: "FLAT_TYRE",
        vehicleClass: "CITADINE",
        pickup: { lat: 36.19, lng: 5.41 },
        pickupManual: true,
      },
    });
    expect(direct.ok()).toBeTruthy();
    const body = (await direct.json()) as { price?: { totalMinor?: number } };
    const serverPrice = body.price?.totalMinor ?? 0;
    expect(serverPrice).toBeGreaterThan(0);

    await page.goto("/");
    await page.getByRole("button", { name: "عجلة مسطّحة" }).click();
    await page.getByRole("button", { name: "سيارة صغيرة" }).click();
    // The pin the API call priced the same coordinates for.
    await page.getByLabel("أو كتب الإحداثيات يدوياً").fill("36.190, 5.410");
    await page.getByRole("button", { name: "استعمل هاذ الإحداثيات" }).click();
    await page.getByRole("button", { name: "الخطوة التالية" }).click();
    await page.getByRole("button", { name: "بلا وجهة (نصلحو هنا)" }).click();
    await page.getByRole("button", { name: "الخطوة التالية" }).click();

    const shown = await page.getByTestId("price").innerText();
    expect(shown.replace(/[^\d]/g, "")).toContain(String(Math.round(serverPrice / 100)));
  });

  test("an offer is accepted, the job is tracked to completion, and the driver rates it", async ({
    page,
    request,
  }) => {
    const provider = eligibleProvider("TYRE_CHANGE", "CITADINE");
    expect(
      provider,
      "no online CITADINE tyre provider exists in the seeded stack; run `pnpm db:migrate && pnpm seed`",
    ).not.toBeNull();
    if (provider === null) return;

    const session = await login(request);
    await signIn(page, session);
    await page.goto("/");

    // The id comes from the API's answer to the app's own POST, so what follows describes exactly
    // the request the driver confirmed.
    const ids = { current: "" };
    page.on("response", async (response) => {
      if (!/\/v1\/requests$/.test(new URL(response.url()).pathname)) return;
      const body = (await response.json().catch(() => null)) as { id?: unknown } | null;
      if (typeof body?.id === "string") ids.current = body.id;
    });

    const pin = pinNear(provider);
    await page.getByRole("button", { name: "عجلة مسطّحة" }).click();
    await page.getByRole("button", { name: "سيارة صغيرة" }).click();
    await page.getByLabel("أو كتب الإحداثيات يدوياً").fill(`${pin.lat}, ${pin.lng}`);
    await page.getByRole("button", { name: "استعمل هاذ الإحداثيات" }).click();
    await page.getByRole("button", { name: "الخطوة التالية" }).click();
    await page.getByRole("button", { name: "بلا وجهة (نصلحو هنا)" }).click();
    await page.getByRole("button", { name: "الخطوة التالية" }).click();
    await expect(page.getByTestId("price")).toBeVisible();
    await page.getByRole("button", { name: "وافقنا، نبعثوا لميكانيكي" }).click();

    // The customer is now choosing; nothing is dispatched as "accepted" yet.
    await expect(page.getByTestId("proposals")).toBeVisible();

    const requestId = ids.current;
    expect(requestId, "the app's POST was not answered with a request id").not.toBe("");

    const providerSession = await loginWithPhone(request, provider.phone);
    const providerToken = providerSession.accessToken;
    const offerId = await waitForOffer(request, providerToken, requestId);

    // The provider answers at the reference; the CUSTOMER selects it through the real screen, which
    // is the interaction this test exists to prove. Only then does the provider hold the job.
    const proposalId = await answerAtReference(request, providerToken, offerId);
    const choose = page.getByTestId(`proposal-choose-${proposalId}`);
    await expect(choose).toBeVisible({ timeout: 30_000 });
    await choose.click();
    await expect(page.getByTestId("tracking-status")).toContainText("واحد قبل الخدمة", {
      timeout: 30_000,
    });
    await publishPosition(request, providerToken, requestId, provider);

    // Then the job is finished, and the customer is told it is done — not left looking.
    await finishJob(request, providerToken, requestId, pin);
    await expect(page.getByTestId("tracking-status")).toContainText("الخدمة الكملت", {
      timeout: 30_000,
    });

    // And the driver rates the finished job, which is what the trust pipeline reads.
    await expect(page.getByText("كيفاش كانت الخدمة؟")).toBeVisible({ timeout: 30_000 });
    await page.getByRole("button", { name: "5", exact: true }).click();
    await expect(page.getByText("شكراً على تقييمك")).toBeVisible();
  });

  test("unbounded proposals show guidance, warn on a high price, and can be declined to widen", async ({
    page,
    request,
  }) => {
    const provider = eligibleProvider("TYRE_CHANGE", "CITADINE");
    expect(
      provider,
      "no online CITADINE tyre provider exists in the seeded stack; run `pnpm db:migrate && pnpm seed`",
    ).not.toBeNull();
    if (provider === null) return;

    const session = await login(request);
    await signIn(page, session);
    await page.goto("/");

    const ids = { current: "" };
    page.on("response", async (response) => {
      if (!/\/v1\/requests$/.test(new URL(response.url()).pathname)) return;
      const body = (await response.json().catch(() => null)) as { id?: unknown } | null;
      if (typeof body?.id === "string") ids.current = body.id;
    });

    const pin = pinNear(provider);
    await page.getByRole("button", { name: "عجلة مسطّحة" }).click();
    await page.getByRole("button", { name: "سيارة صغيرة" }).click();
    await page.getByLabel("أو كتب الإحداثيات يدوياً").fill(`${pin.lat}, ${pin.lng}`);
    await page.getByRole("button", { name: "استعمل هاذ الإحداثيات" }).click();
    await page.getByRole("button", { name: "الخطوة التالية" }).click();
    await page.getByRole("button", { name: "بلا وجهة (نصلحو هنا)" }).click();
    await page.getByRole("button", { name: "الخطوة التالية" }).click();
    await expect(page.getByTestId("price")).toBeVisible();
    await page.getByRole("button", { name: "وافقنا، نبعثوا لميكانيكي" }).click();
    await expect(page.getByTestId("proposals")).toBeVisible();

    const requestId = ids.current;
    expect(requestId, "the app's POST was not answered with a request id").not.toBe("");
    const providerSession = await loginWithPhone(request, provider.phone);
    const providerToken = providerSession.accessToken;
    const offerId = await waitForOffer(request, providerToken, requestId);

    // Read the frozen reference from the server, then propose 3.2x it through the real provider
    // route. ADR-0018 accepts it and the customer screen must warn, not refuse.
    const board = await request.get(`${API}/requests/${requestId}/proposals`, {
      headers: { authorization: `Bearer ${session.accessToken}` },
    });
    expect(board.ok()).toBeTruthy();
    const boardBody = (await board.json()) as { reference: { totalMinor: number } };
    const highDzd = Math.ceil((boardBody.reference.totalMinor * 3.2) / 100);
    const proposed = await request.post(`${API}/offers/${offerId}/propose`, {
      headers: { authorization: `Bearer ${providerToken}` },
      data: { priceDzd: highDzd },
    });
    expect(proposed.ok(), await proposed.text()).toBeTruthy();
    const proposalId = ((await proposed.json()) as { proposal: { proposalId: string } }).proposal
      .proposalId;

    await expect(page.getByTestId(`proposal-choose-${proposalId}`)).toBeVisible({
      timeout: 30_000,
    });
    await expect(page.getByTestId("proposal-one-only")).toContainText("عرض سائق واحد");
    await expect(page.getByTestId(`proposal-guidance-${proposalId}`)).toContainText("المرجع");
    await expect(page.getByTestId(`proposal-guidance-${proposalId}`)).toContainText(
      "متوسط السائقين",
    );
    await expect(page.getByTestId(`proposal-warning-${proposalId}`)).toContainText("سعر مرتفع");

    // Decline every proposal and widen the search: the request returns to waiting.
    await page.getByTestId("proposal-decline-widen").click();
    await expect(page.getByTestId("proposal-waiting")).toBeVisible({ timeout: 30_000 });
    await expect(page.getByTestId(`proposal-choose-${proposalId}`)).toHaveCount(0);
    const after = await request.get(`${API}/requests/${requestId}`, {
      headers: { authorization: `Bearer ${session.accessToken}` },
    });
    expect(after.ok()).toBeTruthy();
    expect(((await after.json()) as { status: string }).status).toBe("SEARCHING");
  });

  test("cancelling shows the fee rules before it charges anything", async ({ page, request }) => {
    const session = await login(request);
    await signIn(page, session);
    await page.goto("/");

    await page.getByRole("button", { name: "البطارية ماتت" }).click();
    await page.getByRole("button", { name: "سيارة صغيرة" }).click();
    await page.getByLabel("أو كتب الإحداثيات يدوياً").fill("36.190, 5.410");
    await page.getByRole("button", { name: "استعمل هاذ الإحداثيات" }).click();
    await page.getByRole("button", { name: "الخطوة التالية" }).click();
    await page.getByRole("button", { name: "بلا وجهة (نصلحو هنا)" }).click();
    await page.getByRole("button", { name: "الخطوة التالية" }).click();
    await page.getByRole("button", { name: "وافقنا، نبعثوا لميكانيكي" }).click();
    await expect(page.getByTestId("proposals")).toBeVisible();
    // The fee rules live on the tracking screen; this is the driver choosing to manage the request,
    // not a silent cancellation.
    await page.getByRole("button", { name: "متابعة الطلب" }).click();
    await expect(page.getByTestId("tracking-status")).toBeVisible();

    // Cancelling is a two-step: the rules first, the action second. Inside the grace window the
    // tariff says it is free, and that is what the driver is told.
    await page.getByRole("button", { name: "لغي الطلب" }).click();
    await expect(page.getByTestId("cancel-rule")).toContainText("مجاني");
    await page.getByRole("button", { name: "نعم، لغي" }).click();

    // The cancellation is the server's, and the timeline the driver keeps is the server's too — but the
    // words on it are the DRIVER's, not the database's: the timeline renders each status through the
    // catalog (`status.*`), so what a reader sees after cancelling is "تلغات" and never the enum. A
    // test that looked for "CANCELLED" would have passed against a screen that showed a driver a
    // column name.
    await expect(page.getByText("تلغات").first()).toBeVisible();
    // The panel that asked the question is gone: the request is no longer cancellable.
    await expect(page.getByTestId("cancel-rule")).toBeHidden();
  });

  test("the document is Arabic RTL by default and flips to French LTR", async ({ page }) => {
    const session = await login(page.request);
    await signIn(page, session);
    await page.goto("/");

    await expect(page.locator("html")).toHaveAttribute("dir", "rtl");
    await expect(page.locator("html")).toHaveAttribute("lang", "ar");

    await page.getByRole("button", { name: "Français" }).click();

    await expect(page.locator("html")).toHaveAttribute("dir", "ltr");
    await expect(page.locator("html")).toHaveAttribute("lang", "fr");
    await expect(page.getByRole("heading", { level: 1 })).toContainText("RoadHelp DZ");
  });

  test("the RTL layout mirrors: Arabic text renders from the right, French from the left", async ({
    page,
  }) => {
    const session = await login(page.request);
    await signIn(page, session);
    await page.goto("/");

    /**
     * Where the title's TEXT actually sits, measured as a range rather than as a box.
     *
     * A block-level heading's box always spans the container, so its `x` is the container's left
     * edge in both directions — measuring the rendered text is the only way to see which side of
     * the screen it starts on, which is what "RTL" means to the person reading it.
     */
    const measureTitle = (): Promise<{ left: number; width: number } | null> =>
      page.evaluate(() => {
        const heading = document.querySelector("h1");
        if (heading === null) return null;
        const range = document.createRange();
        range.selectNodeContents(heading);
        const rect = range.getBoundingClientRect();
        return { left: rect.left, width: window.innerWidth };
      });

    const arabic = await measureTitle();
    expect(arabic?.left ?? 0).toBeGreaterThan((arabic?.width ?? 1) / 2);

    await page.getByRole("button", { name: "Français" }).click();
    await expect(page.locator("html")).toHaveAttribute("dir", "ltr");

    const french = await measureTitle();
    expect(french?.left ?? Infinity).toBeLessThan((french?.width ?? 0) / 2);
  });

  test("the SOS action is a native sms: anchor that needs no network", async ({ page }) => {
    const session = await login(page.request);
    await signIn(page, session);
    await page.goto("/");

    const sos = page.getByTestId("sos-button");
    const href = await sos.getAttribute("href");
    expect(href?.startsWith("sms:")).toBe(true);
    expect(href).toContain(encodeURIComponent("أحتاج إلى مساعدة على الطريق"));
  });

  test("the emergency numbers come from configuration", async ({ page, request }) => {
    // The configuration IS the source: the digits the UI dials must be the digits the deployment
    // configured (AGENTS.md §6). Read them from the API first, then assert the page renders exactly
    // those — so an operator who corrects a number corrects the app.
    const response = await request.get(`${API}/emergency-numbers`);
    expect(response.ok()).toBeTruthy();
    const body = (await response.json()) as { items?: { phone: string; telUrl: string }[] };
    const items = body.items ?? [];
    expect(items.length).toBeGreaterThan(0);
    expect(items.map((item) => item.phone)).toContain("14");
    expect(items.map((item) => item.phone)).toContain("1055");
    expect(items.map((item) => item.phone)).toContain("17");

    // The SOS dial anchor is the first configured number, as a native tel: link.
    const first = items[0];
    expect(first).toBeDefined();
    if (first === undefined) return;
    await page.goto("/");

    await expect(page.locator(".sos__call")).toHaveAttribute("href", first.telUrl);
    await expect(page.locator(".sos__call")).toHaveText(first.phone);

    // And every configured number is in the list, each as its own tel: anchor.
    //
    // The count is per tel URL, not one: two Algerian services share the digits 14 (Protection
    // Civile and SAMU, AGENTS.md §6), so a list that renders every configured entry has TWO anchors
    // for `tel:14`. Asserting one would demand the app drop a real emergency service to satisfy the
    // test — the digits are the operator's configuration and the list follows it exactly.
    await expect(page.locator(".emergency-numbers__link")).toHaveCount(items.length);
    for (const telUrl of new Set(items.map((item) => item.telUrl))) {
      const configured = items.filter((item) => item.telUrl === telUrl).length;
      await expect(page.locator(`.emergency-numbers__link[href="${telUrl}"]`)).toHaveCount(
        configured,
      );
    }
  });

  test("an offline request is queued with its idempotency key and replayed", async ({ page }) => {
    const session = await login(page.request);
    await signIn(page, session);
    await page.goto("/");
    // Boot exchanges the refresh token and ROTATES it. A reload that interrupts that exchange can
    // leave the tab holding a token the server has already consumed, and then every retry below is
    // unauthenticated (401) while the screen still looks signed out. Wait for the badge the exchange
    // renders before touching the queue.
    await expect(page.locator(".session__phone")).toBeVisible();

    // The queue is local, so this test drives the queue's own storage — which is what the driver's
    // retry goes through — rather than trying to break the network under it.
    await page.evaluate(() => {
      window.localStorage.setItem(
        "roadhelp.offlineQueue.v1",
        JSON.stringify([
          {
            // Unique per run: an idempotency key belongs to the customer that first used it, and a
            // fixed one would be refused (403) by whichever account created it last — which is the
            // server's own good behaviour, not a test artefact.
            key: `e2e-offline-${Date.now()}`,
            problemType: "FLAT_TYRE",
            vehicleClass: "CITADINE",
            pickup: { lat: 36.19, lng: 5.41 },
            pickupManual: true,
            queuedAt: new Date().toISOString(),
            attempts: 0,
          },
        ]),
      );
    });
    // Hold the automatic replay that runs when the restored session arrives. Without this, the
    // queue can empty before Playwright sees the notice: the retry button is the subject here, and a
    // race between a passing flush and the first assertion made this test flaky under load.
    await page.route(/\/v1\/requests$/, (route) =>
      route.request().method() === "POST" ? route.abort() : route.continue(),
    );
    await page.reload();

    await expect(page.getByText("1 طلب محتاج يتبعت")).toBeVisible();
    // The reload boots a SECOND exchange; the retry is only meaningful once it has a session.
    await expect(page.locator(".session__phone")).toBeVisible();
    await page.unroute(/\/v1\/requests$/);
    // A driver taps again when the first retry does not go through, and the queue is built for
    // exactly that: the stored idempotency key makes the second tap a replay, not a second request.
    // The first tap can lose a race with the request the aborted reload left in flight, so poll
    // rather than assuming one tap is enough.
    await expect(async () => {
      const retry = page.getByRole("button", { name: "عاود الإرسال" });
      if (await retry.isVisible()) await retry.click();
      await expect(page.getByText("1 طلب محتاج يتبعت")).toBeHidden({ timeout: 3_000 });
    }).toPass({ timeout: 30_000 });
    // And nothing was reported as failed: a silently failed retry would leave the same notice, so the
    // absence of an error message is part of the evidence rather than decoration.
    expect(await page.locator(".app__error").count(), "the replay reported an error").toBe(0);
  });

  test("the flow is accessible: axe finds no violations", async ({ page }) => {
    const session = await login(page.request);
    await signIn(page, session);
    await page.goto("/");

    // Run it over the real flow rather than a static page: an accessibility problem in a dialog
    // that only appears on the tracking screen is still the driver's problem.
    await page.getByRole("button", { name: "عجلة مسطّحة" }).click();
    await page.getByRole("button", { name: "سيارة صغيرة" }).click();
    await expect(page.getByTestId("map")).toBeVisible();

    const results = await new AxeBuilder({ page })
      .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"])
      .analyze();
    expect(
      results.violations,
      `axe violations: ${JSON.stringify(
        results.violations.map((violation) => ({
          id: violation.id,
          impact: violation.impact,
          nodes: violation.nodes.map((node) => node.html),
        })),
      )}`,
    ).toEqual([]);
  });

  test("the app is installable: a manifest and a registering service worker", async ({ page }) => {
    const session = await login(page.request);
    await signIn(page, session);
    await page.goto("/");

    const manifest = page.locator('link[rel="manifest"]');
    await expect(manifest).toHaveCount(1);

    // A service worker that actually registers is the installable part; the file being served is
    // not the same claim.
    const registered = await page.evaluate(async () => {
      const registration = await navigator.serviceWorker.getRegistration();
      return registration !== undefined;
    });
    expect(registered).toBe(true);
  });
});

test.describe("the flow in French", () => {
  test.beforeEach(async ({ page, request }) => {
    const session = await login(request);
    await signIn(page, session);
    await page.goto("/");
    await page.getByRole("button", { name: "Français" }).click();
  });

  test("a driver can create a request and confirm it in French", async ({ page }) => {
    await page.getByRole("button", { name: "Pneu crevé" }).click();
    await page.getByRole("button", { name: "Citadine" }).click();
    await page.getByLabel("Ou saisissez les coordonnées").fill("36.190, 5.410");
    await page.getByRole("button", { name: "Utiliser ces coordonnées" }).click();
    await page.getByRole("button", { name: "Continuer" }).click();
    await page.getByRole("button", { name: "Sans destination (réparation sur place)" }).click();
    await page.getByRole("button", { name: "Continuer" }).click();

    await expect(page.getByTestId("price")).toBeVisible();
    await page.getByRole("button", { name: "Je confirme, envoyez un mécanicien" }).click();

    await expect(page.getByTestId("proposals")).toBeVisible();
    await expect(page.getByTestId("proposal-waiting")).toContainText("En attente des propositions");
  });

  test("the whole job runs in French too, and the driver rates it", async ({ page, request }) => {
    const provider = eligibleProvider("TYRE_CHANGE", "CITADINE");
    expect(
      provider,
      "no online CITADINE tyre provider exists in the seeded stack; run `pnpm db:migrate && pnpm seed`",
    ).not.toBeNull();
    if (provider === null) return;

    const ids = { current: "" };
    page.on("response", async (response) => {
      if (!/\/v1\/requests$/.test(new URL(response.url()).pathname)) return;
      const body = (await response.json().catch(() => null)) as { id?: unknown } | null;
      if (typeof body?.id === "string") ids.current = body.id;
    });

    const pin = pinNear(provider);
    await page.getByRole("button", { name: "Pneu crevé" }).click();
    await page.getByRole("button", { name: "Citadine" }).click();
    await page.getByLabel("Ou saisissez les coordonnées").fill(`${pin.lat}, ${pin.lng}`);
    await page.getByRole("button", { name: "Utiliser ces coordonnées" }).click();
    await page.getByRole("button", { name: "Continuer" }).click();
    await page.getByRole("button", { name: "Sans destination (réparation sur place)" }).click();
    await page.getByRole("button", { name: "Continuer" }).click();
    await expect(page.getByTestId("price")).toBeVisible();
    await page.getByRole("button", { name: "Je confirme, envoyez un mécanicien" }).click();
    await expect(page.getByTestId("proposals")).toBeVisible();

    const providerSession = await loginWithPhone(request, provider.phone);
    const providerToken = providerSession.accessToken;
    const offerId = await waitForOffer(request, providerToken, ids.current);
    const proposalId = await answerAtReference(request, providerToken, offerId);
    const choose = page.getByTestId(`proposal-choose-${proposalId}`);
    await expect(choose).toBeVisible({ timeout: 30_000 });
    await choose.click();
    await expect(page.getByTestId("tracking-status")).toContainText("Un mécanicien a accepté", {
      timeout: 30_000,
    });
    await publishPosition(request, providerToken, ids.current, provider);

    await finishJob(request, providerToken, ids.current, pin);
    await expect(page.getByTestId("tracking-status")).toContainText("Le service est terminé", {
      timeout: 30_000,
    });

    await expect(page.getByText("Comment s'est passé le service ?")).toBeVisible({
      timeout: 30_000,
    });
    await page.getByRole("button", { name: "4", exact: true }).click();
    await expect(page.getByText("Merci pour votre note")).toBeVisible();
  });
});
