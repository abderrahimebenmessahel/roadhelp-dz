import { defineConfig } from "vitest/config";

/**
 * Integration configuration for the worker.
 *
 * `passWithNoTests: false` on purpose: an empty integration suite must FAIL, never report green
 * (docs/TEST-STRATEGY.md, mandatory case list). Phase 0 has no integration tests — there is no
 * database and no Redis (docs/KNOWN-LIMITS.md KL-01, KL-03) — so this suite is red today, which is the
 * correct signal rather than a defect to suppress.
 */
export default defineConfig({
  test: {
    include: ["src/**/*.integration.spec.ts"],
    environment: "node",
    reporters: ["default"],
    passWithNoTests: false,
    testTimeout: 120_000,
    hookTimeout: 240_000,
    teardownTimeout: 60_000,
    fileParallelism: false,
  },
});
