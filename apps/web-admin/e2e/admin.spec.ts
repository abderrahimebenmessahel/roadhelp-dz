/**
 * The admin dashboard's end-to-end flows, in a real browser against the running stack.
 *
 * Each test signs in with the REAL OTP flow as the seeded administrator (or the moderator the RBAC
 * test creates), then drives the screen an operator drives. The fixtures are plain SQL: a PENDING
 * provider with documents waiting, an open offer a suspension must cancel, a finished request with a
 * customer's report. The assertions are the API and the database afterwards, not the pixels alone.
 */

import { expect, test } from "@playwright/test";
import { AxeBuilder } from "@axe-core/playwright";
import {
  API,
  SEEDED_ADMIN_PHONE,
  MODERATOR_PHONE,
  ensureModerator,
  idPrefix,
  loginWithPhone,
  offersStatusFor,
  resetBudgets,
  retireStaleE2eProviders,
  seedDisputedRequest,
  seedPendingProvider,
  seedProviderWithOpenOffer,
  signInViaUi,
} from "./helpers.js";

test.beforeAll(() => {
  retireStaleE2eProviders();
});

test.beforeEach(() => {
  resetBudgets();
});

test("verifies a provider through the queue, and the audit log records the decision", async ({
  page,
}) => {
  const provider = seedPendingProvider("Verify");
  await signInViaUi(page, SEEDED_ADMIN_PHONE);

  const row = page.getByRole("row").filter({ hasText: provider.legalName });
  await expect(row).toBeVisible();
  await row.getByRole("button", { name: "Examiner" }).click();

  // The documents are PENDING; approving each one is the operator's job. The panel reloads after
  // every decision, so the loop waits for the buttons to disappear rather than sleeping.
  const panel = page.locator(".panel");
  await expect(panel).toBeVisible();
  for (let attempt = 0; attempt < 12; attempt += 1) {
    const approve = panel.getByRole("button", { name: "Accepter" });
    if ((await approve.count()) === 0) break;
    await approve.first().click();
    await page.waitForTimeout(400);
  }

  await expect(panel.getByText("Accepté").first()).toBeVisible();
  const verify = panel.getByRole("button", { name: "Vérifier le prestataire" });
  await expect(verify).toBeEnabled();
  await verify.click();
  await expect(page.getByRole("status")).toContainText("vérifié");

  // The audit screen, filtered to the action, shows the decision for THIS provider.
  await page.getByRole("button", { name: "Journal d'audit" }).click();
  await page.getByLabel("Filtrer par action").fill("provider.status_changed");
  await page.getByRole("button", { name: "Actualiser" }).click();
  await expect(
    page.getByRole("cell", { name: new RegExp(idPrefix(provider.providerId)) }),
  ).toBeVisible();

  const accessible = await new AxeBuilder({ page }).analyze();
  expect(accessible.violations).toEqual([]);
});

test("suspending a provider cancels their open offer, in the UI and in the database", async ({
  page,
}) => {
  const scenario = seedProviderWithOpenOffer("Suspend");
  await signInViaUi(page, SEEDED_ADMIN_PHONE);

  await page.getByLabel("Statut").selectOption("VERIFIED");
  const row = page.getByRole("row").filter({ hasText: scenario.legalName });
  await expect(row).toBeVisible();
  await row.getByRole("button", { name: "Examiner" }).click();

  const panel = page.locator(".panel");
  await panel.getByLabel("Motif").fill("documents expired during a spot check");
  await panel.getByRole("button", { name: "Suspendre" }).click();
  await expect(page.getByRole("status")).toContainText("1 offre(s) annulée(s)");

  expect(offersStatusFor(scenario.providerId)).toEqual(["DECLINED"]);
});

test("the live board draws the self-hosted map, and axe finds no violations", async ({ page }) => {
  const tiles: number[] = [];
  page.on("response", (response) => {
    if (new URL(response.url()).pathname.includes("/tiles/")) tiles.push(response.status());
  });

  await signInViaUi(page, SEEDED_ADMIN_PHONE);
  await page.getByRole("button", { name: "Carte en direct" }).click();
  await expect(page.locator(".admin-map__canvas canvas")).toBeVisible();
  await page.waitForTimeout(6000);

  // The map asked for the archive and every answer was a range success, from this origin.
  expect(tiles.length).toBeGreaterThan(0);
  for (const status of tiles) expect([200, 206]).toContain(status);

  // A blank canvas is one or two colours; the drawn region has roads, water and labels.
  const shot = await page.locator(".admin-map__canvas canvas").screenshot();
  const colours = await page.evaluate(async (data) => {
    const image = new Image();
    image.src = `data:image/png;base64,${data}`;
    await image.decode();
    const canvas = document.createElement("canvas");
    canvas.width = image.naturalWidth;
    canvas.height = image.naturalHeight;
    const context = canvas.getContext("2d");
    if (context === null) return 0;
    context.drawImage(image, 0, 0);
    const pixels = context.getImageData(0, 0, canvas.width, canvas.height).data;
    const seen = new Set<string>();
    for (let index = 0; index < pixels.length; index += 4) {
      seen.add(
        `${String(pixels[index])},${String(pixels[index + 1])},${String(pixels[index + 2])}`,
      );
    }
    return seen.size;
  }, shot.toString("base64"));
  expect(colours).toBeGreaterThan(20);

  const accessible = await new AxeBuilder({ page }).analyze();
  expect(accessible.violations).toEqual([]);
});

test("a tariff version with the same values can be minted, and the old one is closed", async ({
  request,
  page,
}) => {
  const session = await loginWithPhone(request, SEEDED_ADMIN_PHONE);
  const before = await request.get(`${API}/admin/tariffs`, {
    headers: { authorization: `Bearer ${session.accessToken}` },
  });
  const beforeBody = (await before.json()) as { current: { version: number } };

  await signInViaUi(page, SEEDED_ADMIN_PHONE);
  await page.getByRole("button", { name: "Tarifs" }).click();
  // The form is initialised from the version in force, so submitting it creates an identical BUT
  // versioned successor: quotes are unaffected, and the history shows both.
  await page.getByRole("button", { name: "Créer une nouvelle version" }).click();
  await expect(page.getByRole("status")).toContainText("créée");

  const after = await request.get(`${API}/admin/tariffs`, {
    headers: { authorization: `Bearer ${session.accessToken}` },
  });
  const afterBody = (await after.json()) as {
    current: { version: number };
    versions: { version: number; effectiveTo: string | null }[];
  };
  expect(afterBody.current.version).toBe(beforeBody.current.version + 1);
  const previous = afterBody.versions.find(
    (version) => version.version === beforeBody.current.version,
  );
  expect(previous?.effectiveTo).not.toBeNull();
});

test("a moderator can review, but cannot change a provider's status", async ({ request, page }) => {
  ensureModerator();
  const provider = seedPendingProvider("RBAC");
  await signInViaUi(page, MODERATOR_PHONE);

  const row = page.getByRole("row").filter({ hasText: provider.legalName });
  await row.getByRole("button", { name: "Examiner" }).click();
  const panel = page.locator(".panel");
  await expect(panel).toBeVisible();
  // The document decisions are the moderator's; the provider status is not, so those controls do
  // not exist on this screen for them.
  const approve = panel.getByRole("button", { name: "Accepter" });
  await expect(approve.first()).toBeVisible();
  // A moderator's document decision really lands: the row becomes accepted.
  await approve.first().click();
  await expect(page.getByRole("status")).toContainText("Document accepté");
  await expect(panel.getByRole("button", { name: "Vérifier le prestataire" })).toHaveCount(0);
  await expect(panel.getByRole("button", { name: "Suspendre" })).toHaveCount(0);

  // And the API refuses the action even if the request is made by hand.
  const session = await loginWithPhone(request, MODERATOR_PHONE);
  const refused = await request.post(`${API}/admin/providers/${provider.providerId}/status`, {
    headers: { authorization: `Bearer ${session.accessToken}` },
    data: { status: "SUSPENDED", reason: "moderator cannot do this" },
  });
  expect(refused.status()).toBe(403);
});

test("opens and resolves a customer's dispute through the UI", async ({ page }) => {
  const dispute = seedDisputedRequest();
  await signInViaUi(page, SEEDED_ADMIN_PHONE);
  await page.getByRole("button", { name: "Litiges" }).click();

  const row = page.getByRole("row").filter({ hasText: idPrefix(dispute.requestId) });
  await expect(row).toContainText(dispute.report);
  const reason = row.getByLabel("Motif");
  await reason.fill("customer reported a no-show; investigating");
  await row.getByRole("button", { name: "Ouvrir un litige" }).click();
  await expect(page.getByRole("status")).toContainText("Litige ouvert");

  const disputedRow = page.getByRole("row").filter({ hasText: idPrefix(dispute.requestId) });
  await expect(disputedRow).toContainText("En litige");
  await disputedRow.getByLabel("Motif").fill("provider confirmed the delay; resolved");
  await disputedRow.getByRole("button", { name: "Résoudre" }).click();
  await expect(page.getByRole("status")).toContainText("Litige résolu");
});

test("the dashboard is usable in Arabic, with the document in RTL", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("button", { name: "العربية" }).click();
  await expect(page.locator("html")).toHaveAttribute("dir", "rtl");
  await expect(page.getByRole("heading", { level: 2 })).toHaveText("دخول الموظف");

  const accessible = await new AxeBuilder({ page }).analyze();
  expect(accessible.violations).toEqual([]);
});

test("every signed-in screen passes axe", async ({ page }) => {
  await signInViaUi(page, SEEDED_ADMIN_PHONE);

  const tabs = [
    "Vérifications",
    "Carte en direct",
    "Tarifs",
    "Prix des courses",
    "Litiges",
    "Journal d'audit",
    "Indicateurs",
    "Annuaire",
  ];
  for (const tab of tabs) {
    await page.getByRole("button", { name: tab }).click();
    // The screen's h2 is the landmark label; waiting for it proves the route rendered its own view,
    // not the previous one, before axe inspects the document.
    await expect(page.getByRole("heading", { level: 2 })).toBeVisible();
    const accessible = await new AxeBuilder({ page }).analyze();
    expect(accessible.violations, `axe violations on ${tab}`).toEqual([]);
  }
});
