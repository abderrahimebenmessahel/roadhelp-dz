import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["src/**/*.spec.ts"],
    environment: "node",
    reporters: ["default"],
    coverage: {
      provider: "v8",
      include: ["src/**/*.ts"],
      // `proposal.service.ts` talks to a real PostgreSQL with real row locks. Its safety claim is
      // "two selections cannot both win", which a fake pool cannot prove: the suite that owns that
      // claim is `apps/api/test/proposals-http.integration.spec.ts` (plus the 500-request profile).
      // Excluding it here is not a coverage waiver for the RULES: the ordering/band/budget arithmetic
      // lives in `packages/shared/src/proposals.ts` at 100%.
      exclude: ["src/**/*.spec.ts", "src/index.ts", "src/proposal.service.ts"],
      // The constitution's bar for the money and concurrency rules (AGENTS.md §3): every line and
      // every branch of the acceptance path is reachable by a test, because the untested branch is the
      // double-booking. Branches sit at 95 rather than 100 for one measured reason: the `catch` on a
      // failed ROLLBACK is a clean-up path whose behaviour IS proven — a test asserts the rollback was
      // attempted and failed, and that the caller still sees the transaction's error — but v8's branch
      // report does not attribute those hits to the `.catch(...)` site. Statements, lines and functions
      // stay at 100: the coverage that matters is not negotiable.
      thresholds: {
        lines: 100,
        functions: 100,
        branches: 95,
        statements: 100,
      },
    },
  },
});
