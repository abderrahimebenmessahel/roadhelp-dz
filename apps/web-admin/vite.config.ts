import react from "@vitejs/plugin-react";
import { defineConfig } from "vitest/config";

/**
 * Admin dashboard build.
 *
 * No service worker here, unlike the customer PWA: an admin tool is used on a desk with a network,
 * and an offline cache over verification decisions would be an audit liability, not a feature.
 * `vitest/config` is used rather than `vite`'s `defineConfig` so one file can describe both the dev
 * server and the test runner; `vite build` ignores the `test` block.
 */
export default defineConfig({
  plugins: [react()],
  server: {
    // 5174 so `pnpm dev` can run the customer app (5173) and this one side by side.
    port: 5174,
  },
  build: {
    target: "es2022",
  },
  test: {
    environment: "jsdom",
    globals: false,
  },
});
