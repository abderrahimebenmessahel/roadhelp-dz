import { defineConfig } from "vitest/config";

/**
 * The UI package is the only place with component tests for now, so it owns its own runner config.
 *
 * `environment: "jsdom"` because every component under test reads `document` (RtlProvider writes to
 * it, the switcher reads focus/keyboard behaviour). `globals: false` keeps the suite in the same
 * style as the rest of the monorepo: `describe`/`it`/`expect` are imported, never ambient, so a run
 * in a different runner (or an editor) cannot silently rely on a global that is not configured.
 */
export default defineConfig({
  test: {
    environment: "jsdom",
    globals: false,
    setupFiles: ["./src/test-setup.ts"],
    include: ["src/**/*.test.ts", "src/**/*.test.tsx"],
  },
});
