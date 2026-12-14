/**
 * Admin dashboard e2e: a real browser against the built dashboard and the running API.
 *
 * `verify:e2e` builds the app and then runs this suite; compose must be up (the API, Postgres and the
 * tileserver are what the dashboard talks to). The tests drive the REAL OTP flow — the code is read
 * from the API container's console channel, exactly as a developer would — and the real admin routes.
 */

import { defineConfig, devices } from "@playwright/test";

export default defineConfig({
  testDir: "./e2e",
  fullyParallel: false,
  // One worker: every test writes to the same stack, and a second browser would interleave a
  // suspension with another test's dispatch assertions.
  workers: 1,
  retries: 0,
  reporter: [["list"]],
  timeout: 90_000,
  expect: { timeout: 10_000 },
  use: {
    baseURL: "http://127.0.0.1:4175",
    trace: "retain-on-failure",
  },
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"] } }],
  webServer: {
    command: "pnpm exec vite preview --port 4175 --strictPort --host 127.0.0.1",
    url: "http://127.0.0.1:4175",
    // Never adopt whatever is already on the port: a foreign dev server there makes the suite
    // test another application and pass or fail for the wrong reason (the customer suite hit
    // exactly this). The two suites run sequentially, so owning 4175 for the run is enough.
    reuseExistingServer: false,
    timeout: 60_000,
  },
});
