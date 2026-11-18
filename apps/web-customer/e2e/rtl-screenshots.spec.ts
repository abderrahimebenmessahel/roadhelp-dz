/**
 * The RTL visual check, as evidence rather than as an assertion about geometry.
 *
 * Phase 3 asks for "RTL visual checks". This file takes the screenshots: the Arabic (RTL) build and
 * the French (LTR) build of the same screen, side by side, so a human — or the phase report — can
 * see that the layout genuinely mirrors rather than merely flipping the text direction.
 *
 * The geometry assertions live in request-flow.spec.ts; this is the picture.
 */

import { expect, test } from "@playwright/test";
import { login, resetBudgets, signIn } from "./helpers.js";

test.describe("the RTL visual evidence", () => {
  test.beforeAll(() => {
    resetBudgets();
  });

  test("the flow screen, in Arabic and in French", async ({ page }, testInfo) => {
    const session = await login(page.request);
    await signIn(page, session);
    await page.goto("/");

    // The step where a driver has a choice to make: the same screen in both languages.
    await page.getByRole("button", { name: "عجلة مسطّحة" }).click();
    await expect(page.getByRole("button", { name: "سيارة صغيرة" })).toBeVisible();

    await page.screenshot({
      path: testInfo.outputPath("vehicle-ar.png"),
      fullPage: true,
    });

    // Flip to French and photograph the same step.
    await page.getByRole("button", { name: "Français" }).click();
    await expect(page.locator("html")).toHaveAttribute("dir", "ltr");
    await page.getByRole("button", { name: "Citadine" }).click();
    // The map is a lazy chunk whose tiles arrive after it mounts: a screenshot taken immediately
    // would record a rectangle, not the region. This waits for the canvas and lets the tiles land.
    await expect(page.locator(".map canvas")).toBeVisible();
    await page.waitForTimeout(4000);
    await page.screenshot({
      path: testInfo.outputPath("vehicle-fr.png"),
      fullPage: true,
    });

    // And the tracking screen, which is the one a driver stares at.
    await page.getByLabel("Ou saisissez les coordonnées").fill("36.190, 5.410");
    await page.getByRole("button", { name: "Utiliser ces coordonnées" }).click();
    await page.getByRole("button", { name: "Continuer" }).click();
    await page.getByRole("button", { name: "Sans destination (réparation sur place)" }).click();
    await page.getByRole("button", { name: "Continuer" }).click();
    await expect(page.getByTestId("price")).toBeVisible();
    await page.screenshot({ path: testInfo.outputPath("price-fr.png"), fullPage: true });
  });
});
