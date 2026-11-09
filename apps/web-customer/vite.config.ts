import react from "@vitejs/plugin-react";
import { defineConfig } from "vitest/config";
import { VitePWA } from "vite-plugin-pwa";

/**
 * Customer PWA build.
 *
 * `vitest/config` is used rather than `vite`'s own `defineConfig` because this one file has to
 * describe both the dev server and the test runner; the `test` block is read by Vitest and ignored
 * by `vite build`.
 */
export default defineConfig({
  plugins: [
    react(),
    /**
     * WHY a service worker at all (AGENTS.md §6): the SOS action and the emergency numbers must work
     * with no network. The precache holds the app shell and these runtime rules hold the data.
     * `registerType: "prompt"` rather than "autoUpdate" — a background refresh that silently swaps
     * the shell under a driver mid-request is worse than a prompt asking them to reload.
     */
    VitePWA({
      registerType: "prompt",
      manifest: {
        /**
         * No `icons` array: no binary assets are committed to this repository and a manifest entry
         * pointing at a missing file fails installability with a 404 rather than degrading
         * gracefully. Phase 3 adds the maskable icon set (docs/ROADMAP.md B-13, B-14).
         */
        name: "نجدة الطريق / RoadHelp DZ",
        short_name: "نجدة",
        lang: "ar",
        dir: "rtl",
        display: "standalone",
        start_url: "/",
        theme_color: "#0f766e",
        background_color: "#ffffff",
      },
      workbox: {
        /**
         * WHAT is cached and why: the API is read-mostly from the customer side (tariff, dispatch
         * candidates, emergency numbers), so stale-while-revalidate gives an instant second visit
         * from cache while a fresh copy is fetched in the background. Writes are NOT cached — a
         * request creation must go to the network or fail loudly, never be silently retried.
         */
        runtimeCaching: [
          {
            urlPattern: /\/v1\//,
            handler: "StaleWhileRevalidate",
            options: {
              cacheName: "roadhelp-api-v1",
              expiration: { maxEntries: 50 },
            },
          },
        ],
      },
    }),
  ],
  server: {
    // 5173 is the port the e2e suite and the docs use for the customer app; web-admin takes 5174 so
    // `pnpm dev` can run both without a clash.
    port: 5173,
  },
  build: {
    // Mobile-first: the target has to match the phones Algeria's drivers actually carry, and this
    // keeps the modern-class output small. es2022 is the floor Chrome/Safari have supported for
    // years, so nothing here needs down-levelling.
    target: "es2022",
  },
  test: {
    environment: "jsdom",
    globals: false,
  },
});
