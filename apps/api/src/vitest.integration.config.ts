import { defineConfig } from "vitest/config";

/**
 * Integration configuration.
 *
 * `passWithNoTests: false` is deliberate and important (docs/TEST-STRATEGY.md M-cases): an empty
 * integration suite must FAIL, not report green. Phase 0 has no integration tests because there is
 * no database and no running server (docs/KNOWN-LIMITS.md KL-03), so this suite is red today — the
 * correct signal, not a defect to suppress.
 *
 * The long timeouts exist because Testcontainers has to pull and start PostgreSQL+PostGIS before
 * the first test can run.
 */
export default defineConfig({
  test: {
    include: ["src/**/*.integration.spec.ts", "test/**/*.integration.spec.ts"],
    environment: "node",
    reporters: ["default"],
    passWithNoTests: false,
    // Phase 2 drives 500 requests through the real acceptance path; the default 120 s cuts it off.
    testTimeout: 900_000,
    hookTimeout: 300_000,
    teardownTimeout: 60_000,
    fileParallelism: false,
  },
});
