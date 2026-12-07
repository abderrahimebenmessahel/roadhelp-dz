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

import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import { login, signIn } from "./helpers.js";

/** What the browser did during the flow. */
interface BrowserWatch {
  readonly consoleErrors: string[];
  readonly cspViolations: string[];
  readonly tileUrls: string[];
  readonly tileStatuses: number[];
  /**
   * Every /tiles/ range response and its byte length, asynchronously.
   *
   * The PMTiles protocol does not fetch one URL per tile: it fetches BYTE RANGES of the archive, and
   * a range that answers 206 with zero bytes is a "successful" request that carries no tile. The
   * objective's "none is empty" is this field.
   */
  readonly tileResponses: { url: string; status: number; bytes: number }[];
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
    tileResponses: { url: string; status: number; bytes: number }[];
    glyphUrls: string[];
    glyphStatuses: number[];
  } = {
    consoleErrors: [],
    cspViolations: [],
    tileUrls: [],
    tileStatuses: [],
    tileResponses: [],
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
    const status = response.status();
    void response
      .body()
      .then((body) => {
        watch.tileResponses.push({ url, status, bytes: body.length });
      })
      .catch(() => {
        watch.tileResponses.push({ url, status, bytes: -1 });
      });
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

/** A point on the route, lng/lat. */
interface RouteSample {
  readonly lng: number;
  readonly lat: number;
}

/** The real OSRM route Setif -> Bordj Bou Arreridj, from the stack's own routing engine. */
async function osrmRouteCoordinates(request: APIRequestContext): Promise<readonly RouteSample[]> {
  const response = await request.get(
    "http://127.0.0.1:5000/route/v1/driving/5.4137,36.1911;5.0567,36.0731" +
      "?geometries=geojson&overview=full&alternatives=false",
  );
  expect(response.ok(), `OSRM answered ${String(response.status())}`).toBe(true);
  const body = (await response.json()) as {
    routes?: { geometry?: { coordinates?: [number, number][] } }[];
  };
  const coordinates = body.routes?.[0]?.geometry?.coordinates ?? [];
  expect(coordinates.length, "the OSRM route has no geometry").toBeGreaterThan(100);
  const samples: RouteSample[] = [];
  for (const [lng, lat] of coordinates) samples.push({ lng, lat });
  return samples;
}

/** The same points, one every ~500 m along the polyline. */
function sampleEvery500m(coordinates: readonly RouteSample[]): readonly RouteSample[] {
  const R = 6371000;
  const distance = (a: RouteSample, b: RouteSample): number => {
    const dLat = ((b.lat - a.lat) * Math.PI) / 180;
    const dLng = ((b.lng - a.lng) * Math.PI) / 180;
    const lat1 = (a.lat * Math.PI) / 180;
    const lat2 = (b.lat * Math.PI) / 180;
    const h = Math.sin(dLat / 2) ** 2 + Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLng / 2) ** 2;
    return 2 * R * Math.asin(Math.sqrt(h));
  };
  const samples: RouteSample[] = [];
  const first = coordinates[0];
  if (first === undefined) return [];
  samples.push(first);
  let carry = 0;
  for (let index = 1; index < coordinates.length; index += 1) {
    const from = coordinates[index - 1];
    const to = coordinates[index];
    if (from === undefined || to === undefined) continue;
    const length = distance(from, to);
    if (length === 0) continue;
    let travelled = 500 - carry;
    while (travelled <= length) {
      const t = travelled / length;
      samples.push({
        lng: from.lng + (to.lng - from.lng) * t,
        lat: from.lat + (to.lat - from.lat) * t,
      });
      travelled += 500;
    }
    carry = length - (travelled - 500);
  }
  return samples;
}

interface CoverageResult {
  readonly covered: number;
  readonly total: number;
  readonly misses: { lng: number; lat: number }[];
}

/**
 * Ask the MAP, at z12 and z13, whether a road is rendered under each sampled point.
 *
 * This is the assertion the grey-map and fragmented-road bugs both needed and did not have: a
 * canvas with pixels can still be a map with holes. `queryRenderedFeatures` answers about the
 * rendered road layers at a screen rectangle, so a +/-6 px box is "a road within a few pixels" and
 * a road that a tile builder dropped (a ramp class missing from its vocabulary, or a segment
 * dropped because it crossed a tile edge) answers NO here even though the pixels elsewhere are
 * colourful.
 *
 * The map is jumped to each sample, not fitted to the route: at z12 the 44 km route is far wider
 * than any viewport, and a pixel is only meaningful at the scale it was queried at.
 */
async function measureRouteCoverage(
  page: Page,
  samples: readonly RouteSample[],
): Promise<Record<"12" | "13", CoverageResult>> {
  return page.evaluate(
    async ({ points, tolerance }) => {
      const map = (
        window as {
          __roadhelpMap?: {
            jumpTo: (options: { center: [number, number]; zoom: number }) => void;
            once: (event: string, listener: () => void) => void;
            off: (event: string, listener: () => void) => void;
            project: (lngLat: [number, number]) => { x: number; y: number };
            queryRenderedFeatures: (
              box: [[number, number], [number, number]],
              options: { layers: string[] },
            ) => unknown[];
            areTilesLoaded: () => boolean;
          };
        }
      ).__roadhelpMap;
      if (map === undefined) throw new Error("the map handle is missing");

      const nextFrame = (): Promise<void> =>
        new Promise((resolve) => {
          requestAnimationFrame(() => {
            resolve();
          });
        });
      const idle = (): Promise<void> =>
        new Promise((resolve) => {
          let settled = false;
          const done = (): void => {
            if (settled) return;
            settled = true;
            map.off("idle", done);
            resolve();
          };
          map.once("idle", done);
          setTimeout(done, 4000);
        });

      const result: Record<string, { covered: number; total: number; misses: unknown[] }> = {};
      for (const zoom of [12, 13] as const) {
        let covered = 0;
        const misses: { lng: number; lat: number }[] = [];
        for (const point of points) {
          map.jumpTo({ center: [point.lng, point.lat], zoom });
          if (!map.areTilesLoaded()) await idle();
          await nextFrame();
          const screen = map.project([point.lng, point.lat]);
          const hits = map.queryRenderedFeatures(
            [
              [screen.x - tolerance, screen.y - tolerance],
              [screen.x + tolerance, screen.y + tolerance],
            ],
            { layers: ["roads-minor", "roads-major"] },
          );
          if (hits.length > 0) covered += 1;
          else misses.push(point);
        }
        result[String(zoom)] = { covered, total: points.length, misses };
      }
      return result as Record<"12" | "13", CoverageResult>;
    },
    { points: samples, tolerance: 6 },
  );
}

/**
 * How many pixels of the screenshot are the major-road colour (#f5b942).
 *
 * The canvas is captured by Playwright (a real WebGL presentation, because MapLibre sets
 * `preserveDrawingBuffer: false`) and decoded back inside the page, so no Node image dependency is
 * added. The tolerance covers antialiasing; the background (#e8e2d9) and the white minor roads are
 * far from this colour, so a count above zero means the YELLOW road actually painted.
 */
async function countMajorRoadPixels(page: Page): Promise<number> {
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
    let count = 0;
    for (let index = 0; index < pixels.length; index += 4) {
      const r = pixels[index];
      const g = pixels[index + 1];
      const b = pixels[index + 2];
      if (r === undefined || g === undefined || b === undefined) continue;
      if (Math.abs(r - 245) <= 28 && Math.abs(g - 185) <= 28 && Math.abs(b - 66) <= 32) {
        count += 1;
      }
    }
    return count;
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

    test("the main road is CONTINUOUS along the real Setif -> Bordj Bou Arreridj route", async ({
      page,
      request,
    }) => {
      // The assertion the fragmented-road bug needed: "the canvas has pixels" was true while roads
      // were missing at every tile edge and every motorway ramp. A road is now asked for, pixel by
      // pixel, at the two zooms a navigating driver uses.
      test.setTimeout(240_000);
      const watch = await watchBrowser(page);
      const token = await login(request);
      await signIn(page, token);

      // The handle the suite uses to call the map's own query API; absent for ordinary visitors.
      await page.addInitScript(() => {
        (window as { __ROADHELP_MAP_E2E__?: boolean }).__ROADHELP_MAP_E2E__ = true;
      });
      await openLocationStep(page, locale);
      await page.waitForFunction(() =>
        Boolean((window as { __roadhelpMap?: unknown }).__roadhelpMap),
      );

      const route = await osrmRouteCoordinates(request);
      const samples = sampleEvery500m(route);
      expect(samples.length, "the route produced no 500 m samples").toBeGreaterThan(50);

      // (a) a rendered road within +/-6 px of every sample, at z12 and z13, for at least 95%.
      const coverage = await measureRouteCoverage(page, samples);
      for (const zoom of ["12", "13"] as const) {
        const measured = coverage[zoom];
        expect(measured.total).toBe(samples.length);
        const ratio = measured.covered / measured.total;
        expect(
          ratio,
          `z${zoom}: ${String(measured.covered)}/${String(measured.total)} sampled points have a road; ` +
            `first misses: ${JSON.stringify(measured.misses.slice(0, 5))}`,
        ).toBeGreaterThanOrEqual(0.95);
      }

      // (b) every range request the panning caused answered 200/206 with BYTES. A 206 with an empty
      // body is a "successful" request that carries no tile, which is what this rules out. Responses
      // whose body was cut by the next jump (`bytes === -1`) are aborts, not empty tiles.
      const completed = watch.tileResponses.filter((response) => response.bytes >= 0);
      expect(completed.length, "panning along the route fetched no tiles").toBeGreaterThan(10);
      for (const response of completed) {
        expect([200, 206], `${response.url} answered ${String(response.status)}`).toContain(
          response.status,
        );
        expect(
          response.bytes,
          `${response.url} answered ${String(response.status)} with an empty body`,
        ).toBeGreaterThan(0);
      }

      // (c) the major-road colour actually painted, at the middle of the route (the A2).
      const middle = samples[Math.floor(samples.length / 2)];
      if (middle === undefined) throw new Error("the route has no midpoint sample");
      await page.evaluate(
        ({ lng, lat }) => {
          const map = (
            window as {
              __roadhelpMap?: {
                jumpTo: (options: { center: [number, number]; zoom: number }) => void;
              };
            }
          ).__roadhelpMap;
          if (map === undefined) throw new Error("the map handle is missing");
          map.jumpTo({ center: [lng, lat], zoom: 13 });
        },
        { lng: middle.lng, lat: middle.lat },
      );
      // Let the tile for the new centre arrive and the frame present it.
      await page.waitForTimeout(2500);
      const yellow = await countMajorRoadPixels(page);
      expect(yellow, "no major-road pixels were painted at the route midpoint").toBeGreaterThan(
        100,
      );

      // (d) nothing was refused, and nothing threw, the assertions that make the rest durable.
      const violations = await cspViolations(page);
      expect(violations, "the CSP refused something during the route sweep").toEqual([]);
      expect(watch.consoleErrors, "the browser logged an error during the route sweep").toEqual([]);
      await expect(page.locator(".map--unavailable")).toHaveCount(0);
    });
  });
}
