/**
 * The map, asserted rather than photographed.
 *
 * WHY THIS FILE EXISTS: Phase 3 shipped a map that rendered as a grey box in a real browser while
 * every test was green — because no test ever asked whether the map DRAWS anything. The suite took
 * screenshots, and a screenshot of an empty region is a perfectly valid screenshot. The cause (the
 * CSP refusing MapLibre's blob worker, then refusing the tileserver's origin) is in ADR-0016.
 *
 * So the things that were missing are asserted here, in both languages, on every run:
 *
 *   1. the canvas exists and has NON-BLANK pixels after load;
 *   2. every request to /tiles/ succeeds (200 or 206);
 *   3. the place-name labels draw, which means the self-hosted glyph ranges load;
 *   4. the run produced ZERO console errors and ZERO CSP violation reports.
 *
 * The fourth is the one that makes the first three durable: anything the browser refuses — a worker,
 * a fetch, a glyph range, a style — fails this file instead of quietly emptying the map again. That
 * is exactly how the label bug was found: MapLibre asked for the 65024-65279 glyph range, the
 * generator had written 65136-65279 (not a multiple of 256, so no renderer ever asks for it), the
 * request 404'd, the console logged an error, and the labels silently did not render. A test that
 * counts colours but ignores the console would have been green.
 */

import { expect, test, type Page } from "@playwright/test";
import { login, signIn } from "./helpers.js";

/** What the browser did during the flow. */
interface BrowserWatch {
  readonly consoleErrors: string[];
  readonly cspViolations: string[];
  readonly tileUrls: string[];
  readonly tileStatuses: number[];
  readonly glyphUrls: string[];
  readonly glyphStatuses: number[];
}

/**
 * Attach the listeners that make an invisible failure visible.
 *
 * `securitypolicyviolation` is the browser's own event for a refused resource, which catches what a
 * CSP blocks without any message reaching the console — the console listener alone misses the cases
 * where a report is never printed.
 */
async function watchBrowser(page: Page): Promise<BrowserWatch> {
  const watch: {
    consoleErrors: string[];
    cspViolations: string[];
    tileUrls: string[];
    tileStatuses: number[];
    glyphUrls: string[];
    glyphStatuses: number[];
  } = {
    consoleErrors: [],
    cspViolations: [],
    tileUrls: [],
    tileStatuses: [],
    glyphUrls: [],
    glyphStatuses: [],
  };

  page.on("console", (message) => {
    // `error` only: this stack renders WebGL in software (SwiftShader) in CI, which prints
    // deprecation warnings and a "GPU stall due to ReadPixels" note on every load. Those are noise;
    // an ERROR is the browser telling us something was refused or thrown.
    if (message.type() === "error") watch.consoleErrors.push(message.text());
  });
  page.on("pageerror", (error) => watch.consoleErrors.push(`[pageerror] ${error.message}`));
  page.on("response", (response) => {
    const url = response.url();
    const path = new URL(url).pathname;
    if (!path.includes("/tiles/")) return;
    if (path.includes("/glyphs/")) {
      watch.glyphUrls.push(url);
      watch.glyphStatuses.push(response.status());
      return;
    }
    watch.tileUrls.push(url);
    watch.tileStatuses.push(response.status());
  });

  await page.addInitScript(() => {
    (window as unknown as { __cspViolations: string[] }).__cspViolations = [];
    // The event is already typed by the DOM lib as SecurityPolicyViolationEvent, so the handler
    // takes it directly — the assertion that used to be here was redundant.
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

/** Drive to the location step — the first screen that renders the map. */
async function openLocationStep(page: Page, locale: "ar" | "fr"): Promise<void> {
  await page.goto("/");
  if (locale === "fr") {
    await page.getByRole("button", { name: "Français" }).click();
  }
  await page
    .getByRole("button", locale === "ar" ? { name: "عجلة مسطّحة" } : { name: "Pneu crevé" })
    .click();
  await page
    .getByRole("button", locale === "ar" ? { name: "سيارة صغيرة" } : { name: "Citadine" })
    .click();
  await expect(page.locator(".map canvas")).toBeVisible();
}

/**
 * The distinct colours in a screenshot of the map's canvas.
 *
 * The screenshot is taken by Playwright (a real capture, so it sees the WebGL surface's presentation
 * rather than an empty drawing buffer) and decoded BACK inside the same browser: a PNG decoder in
 * Node would be a dependency, and reading the WebGL buffer directly returns nothing because
 * MapLibre sets `preserveDrawingBuffer: false`.
 */
async function distinctCanvasColours(page: Page): Promise<number> {
  const shot = await page.locator(".map canvas").screenshot();
  const base64 = shot.toString("base64");
  return page.evaluate(async (data) => {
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
    const colours = new Set<string>();
    for (let index = 0; index < pixels.length; index += 4) {
      colours.add(
        `${String(pixels[index])},${String(pixels[index + 1])},${String(
          pixels[index + 2],
        )},${String(pixels[index + 3])}`,
      );
    }
    return colours.size;
  }, base64);
}

for (const locale of ["ar", "fr"] as const) {
  test.describe(`the map draws, in ${locale === "ar" ? "Arabic (RTL)" : "French"}`, () => {
    test("the canvas paints, the tiles answer, the labels draw, and nothing is refused", async ({
      page,
      request,
    }) => {
      const watch = await watchBrowser(page);
      const token = await login(request);
      await signIn(page, token);

      await openLocationStep(page, locale);
      // Give the tiles time to arrive and the map a frame to draw them: a PMTiles read is a series
      // of range requests, and the first paint follows the last one.
      await page.waitForTimeout(6000);

      // (a) the canvas EXISTS and has NON-BLANK pixels.
      const box = await page.locator(".map canvas").boundingBox();
      expect(box, "the map canvas has no box: it is not laid out").not.toBeNull();
      expect(box?.width ?? 0).toBeGreaterThan(100);
      expect(box?.height ?? 0).toBeGreaterThan(100);
      const colours = await distinctCanvasColours(page);
      // A blank or solid canvas is one or two colours; a drawn region — background, antialiased
      // roads, the attribution text — is hundreds. The threshold is far below both so the assertion
      // is about "something is drawn", not about a specific renderer's antialiasing.
      expect(colours, "the canvas is blank: the map drew nothing").toBeGreaterThan(20);

      // (b) the TILES answered.
      expect(watch.tileUrls.length, "no /tiles/ request was made").toBeGreaterThan(0);
      for (const [index, status] of watch.tileStatuses.entries()) {
        expect([200, 206], `tile ${String(index)} answered ${String(status)}`).toContain(status);
      }
      // And they came from THIS origin: a map that reaches a third-party tile server fails here,
      // even when the CSP happens to allow it (AGENTS.md §4, ADR-0011).
      const baseOrigin = new URL(page.url()).origin;
      for (const [index, url] of watch.tileUrls.entries()) {
        expect(new URL(url).origin, `tile ${String(index)} is cross-origin: ${url}`).toBe(
          baseOrigin,
        );
      }

      // (c) the PLACE-NAME LABELS draw, which means the self-hosted glyphs load.
      //
      // A glyph range is only requested when a label with text in that range is about to be drawn,
      // so "the Arabic block was requested" IS "an Arabic place name is on screen". The ranges are
      // generated by `pnpm maps:glyphs` from the committed OFL font into
      // `data/maps/tiles/glyphs/`, served from this origin — and a range the generator wrote at the
      // wrong offset 404s, which the console assertion below catches.
      expect(
        watch.glyphUrls.length,
        "no glyph range was requested: no label has text",
      ).toBeGreaterThan(0);
      for (const [index, status] of watch.glyphStatuses.entries()) {
        expect(
          [200, 206],
          `glyph range ${String(index)} (${watch.glyphUrls[index]}) answered ${String(status)}`,
        ).toContain(status);
      }
      // The Arabic block (U+0600–U+06FF, asked for as 1536-1791): the product is Arabic-first, and
      // this is what proves the label is really the Arabic name and not the Latin fallback.
      expect(
        watch.glyphUrls.some((url) => url.includes("1536-1791")),
        "the Arabic glyph range was never requested: no Arabic label is drawn",
      ).toBe(true);

      // (d) nothing was refused, and nothing threw.
      const violations = await cspViolations(page);
      expect(violations, "the CSP refused something during the flow").toEqual([]);
      expect(watch.consoleErrors, "the browser logged an error during the flow").toEqual([]);

      // The map is not showing an error instead of itself: a constructor failure renders the
      // "unavailable" explanation, which would pass a screenshot check and is exactly the grey box.
      await expect(page.locator(".map--unavailable")).toHaveCount(0);
    });
  });
}
