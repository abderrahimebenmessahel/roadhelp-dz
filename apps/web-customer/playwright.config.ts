/**
 * Playwright configuration for the customer PWA.
 *
 * The tests drive the REAL stack: the built app is served from `vite preview`, and it talks to the
 * API in `compose/docker-compose.yml` (localhost:4000) and to the tileserver (localhost:8081).
 * Nothing is mocked at the HTTP layer, because the point of the suite is that the whole chain —
 * request → dispatch → offer accepted → tracking → rating — works against the services that run.
 *
 * `webServer` starts the preview itself, so `pnpm test:e2e` needs nothing but Docker running for the
 * API.
 */

import { defineConfig, devices } from "@playwright/test";

// 4175, not 4173: an unrelated `vite preview` from another project on this machine held 4173, and
// `reuseExistingServer: true` silently ran this suite against the wrong application. 4175 is already
// in the API's dev CORS allowlist; the customer and admin suites run one after the other, so they do
// not share it at the same time. `false` means the suite starts its own build or fails loudly.
const PORT = 4175;

export default defineConfig({
  testDir: "./e2e",
  fullyParallel: false,
  workers: 1,
  timeout: 90_000,
  expect: { timeout: 15_000 },
  reporter: [["list"]],
  use: {
    baseURL: `http://127.0.0.1:${PORT}`,
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
    // The launch region's tiles come from the tileserver, so the browser must be allowed to reach
    // both origins.
    permissions: ["geolocation"],
  },
  projects: [
    {
      name: "chromium",
      use: { ...devices["Desktop Chrome"] },
    },
  ],
  webServer: {
    // `--host 127.0.0.1` because vite preview defaults to `localhost`, which resolves to IPv6 (::1)
    // on this machine while the tests and the API both speak IPv4: the server is reachable and the
    // wait times out anyway.
    // A dedicated script rather than args passed through `pnpm run --`: pnpm forwards a literal
    // `--` to the tool here, so every flag after it was ignored and the server bound to `localhost`
    // (IPv6 on this machine) while the tests spoke IPv4.
    command: `pnpm --filter @roadhelp/web-customer run preview:e2e`,
    url: `http://127.0.0.1:${PORT}`,
    reuseExistingServer: false,
    timeout: 120_000,
  },
});
