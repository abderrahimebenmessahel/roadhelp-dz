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
/**
 * The tiles, forwarded to the compose `tileserver`.
 *
 * The app asks for `/tiles/region.pmtiles` — a RELATIVE URL, so the browser sees same-origin and
 * `connect-src 'self'` is enough — and Vite forwards those to the service that owns the archive.
 * Both `server` and `preview` need it: the Playwright suite runs against `vite preview`, so a proxy
 * in `server` alone would leave every map test green against an app that cannot load a tile.
 */
const tilesProxy = {
  "/tiles": {
    target: "http://localhost:8081",
    changeOrigin: true,
  },
};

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
         * The icons are SVG, not PNG, and that is deliberate: a repository with no binary assets
         * cannot commit a PNG, and an entry pointing at a missing file fails installability with a
         * 404 instead of degrading. `sizes: "any"` tells the platform the mark scales to whatever
         * the launcher needs, which a hand-drawn vector does honestly.
         *
         * The maskable entry is the one that matters for an Arabic-launched icon on Android: the
         * device crops the icon to its own shape, so the mark must live inside the safe zone.
         */
        icons: [
          // The 512 PNG is the one the platform actually installs and draws the splash screen from;
          // the SVGs are the scalable copies for the same mark (docs/ROADMAP.md B-13).
          { src: "/icon-512.png", sizes: "512x512", type: "image/png", purpose: "any" },
          { src: "/icon.svg", sizes: "any", type: "image/svg+xml", purpose: "any" },
          { src: "/icon-maskable.svg", sizes: "any", type: "image/svg+xml", purpose: "maskable" },
        ],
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
         * WHAT is cached and why — this list is deliberately a WHITELIST, not a prefix.
         *
         * The first rule here used to match every `/v1/` path, which cached `GET
         * /v1/requests/{id}`: that response carries the price snapshot, the status timeline, the
         * cancellation rules and — for a provider — the exact pickup coordinates of every open job.
         * Stale-while-revalidate serves the cached body BEFORE revalidating, on a route that carries
         * no `Cache-Control: private`, so on a shared device the next user's app could be served a
         * previous user's dispatch data from disk, and dispatch PII would sit there with no expiry.
         *
         * So the cache now holds exactly what AGENTS.md §6 says must survive a dead network: the
         * emergency numbers (the SOS path), and the public price and symptom data a driver reads
         * before they have an account. Everything else is network-only — a request is re-read from
         * the API, which is the source of truth, and the offline QUEUE is what survives a dropped
         * connection (not the response cache).
         */
        runtimeCaching: [
          {
            // The emergency numbers, which the SOS button dials with the radio off (AGENTS.md §6).
            urlPattern: /\/v1\/emergency-numbers$/,
            handler: "StaleWhileRevalidate",
            options: {
              cacheName: "roadhelp-public-v1",
              expiration: { maxEntries: 10, maxAgeSeconds: 86_400 },
            },
          },
          {
            // The public quote and symptom tree: no account, no personal data.
            urlPattern: /\/(tariffs\/quote|diagnostic)/,
            handler: "StaleWhileRevalidate",
            options: {
              cacheName: "roadhelp-public-v1",
              expiration: { maxEntries: 20, maxAgeSeconds: 3_600 },
            },
          },
          {
            // Everything else the API serves is NETWORK ONLY. A request belongs to one customer, a
            // provider's offer list belongs to one provider, and the socket is the streaming
            // surface: none of it is safe to put on disk.
            urlPattern: /\/v1\//,
            handler: "NetworkOnly",
          },
        ],
      },
    }),
  ],
  server: {
    // 5173 is the port the e2e suite and the docs use for the customer app; web-admin takes 5174 so
    // `pnpm dev` can run both without a clash.
    port: 5173,
    proxy: tilesProxy,
  },
  preview: {
    proxy: tilesProxy,
  },
  build: {
    // Mobile-first: the target has to match the phones Algeria's drivers actually carry, and this
    // keeps the modern-class output small. es2022 is the floor Chrome/Safari have supported for
    // years, so nothing here needs down-levelling.
    target: "es2022",
  },
  test: {
    environment: "jsdom",
    /**
     * A REAL origin, not jsdom's default opaque one. `localStorage` exists only on a non-opaque
     * origin — on `about:blank` jsdom throws on the getter, and the session tests assert what is and
     * is not written there. The app is served at 5173, so the tests run at 5173.
     */
    environmentOptions: { jsdom: { url: "http://localhost:5173/" } },
    globals: false,
    // Unit tests only. The `e2e/` directory holds Playwright specs, whose `test.beforeAll` and
    // `test.describe` come from @playwright/test and throw when vitest loads them — "Playwright
    // Test did not expect test.beforeAll() to be called here" — so the glob has to exclude it.
    // Running the e2e suite is `pnpm test:e2e`, and it needs the whole Docker stack.
    exclude: ["**/node_modules/**", "**/dist/**", "e2e/**"],
  },
});
