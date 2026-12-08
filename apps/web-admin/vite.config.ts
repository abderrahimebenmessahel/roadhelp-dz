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
const tilesProxy = {
  "/tiles": {
    target: "http://localhost:8081",
    changeOrigin: true,
  },
};

/**
 * The production policy, served by `vite preview` too.
 *
 * The browser suite runs against preview, and a policy that exists only in the nginx image is a
 * policy the suite never exercises. These headers mirror `nginx/security-headers.conf`; keep the two
 * in step (Phase 5 security audit, LOW).
 */
const previewHeaders = {
  "Content-Security-Policy":
    "default-src 'self'; script-src 'self'; worker-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'; connect-src 'self' http://localhost:4000 http://127.0.0.1:4000 https://api.roadhelp.dz; frame-src 'none'; object-src 'none'; base-uri 'self'; frame-ancestors 'none'",
  "Permissions-Policy": "geolocation=(), camera=(), microphone=(), payment=(), usb=()",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "strict-origin-when-cross-origin",
  "X-Frame-Options": "DENY",
};

export default defineConfig({
  plugins: [react()],
  server: {
    // 5174 so `pnpm dev` can run the customer app (5173) and this one side by side.
    port: 5174,
    // The live map reads the SAME self-hosted archive as the customer app (AGENTS.md §4: never a
    // public tile server). The browser asks for `/tiles/...`, so the request is same-origin and the
    // admin CSP's `connect-src 'self'` / `worker-src 'self'` are enough.
    proxy: tilesProxy,
  },
  preview: {
    port: 4175,
    proxy: tilesProxy,
    headers: previewHeaders,
  },
  build: {
    target: "es2022",
  },
  test: {
    environment: "jsdom",
    globals: false,
    // Unit tests only. `e2e/` holds Playwright specs whose `test.beforeEach` throws when vitest loads
    // them ("Playwright Test did not expect test.beforeEach() to be called here").
    include: ["src/**/*.test.ts", "src/**/*.test.tsx"],
  },
});
