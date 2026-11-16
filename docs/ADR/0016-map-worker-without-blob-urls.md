# ADR-0016: MapLibre's CSP build with a self-hosted worker; no `blob:` in `worker-src`

- **Status**: Accepted
- **Date**: 2026-11-15
- **Phase**: 3 (defect fix)

## Context

The customer PWA's map rendered as a plain grey box in a real browser while all 14 Playwright tests
and `verify:full` were green, because no test ever asserted that the map draws anything — they take
screenshots, and a screenshot of an empty region is a perfectly valid screenshot.

The reported hypothesis was that the Phase 3 CSP (`worker-src 'self'`, no `blob:`) blocks MapLibre's
worker. Running the app in a real Chromium confirmed it, and showed the failure was total rather than
partial — the worker is constructed before the first tile is requested, so nothing downstream of the
worker ever ran:

```
===== DIAGNOSTIC (http://127.0.0.1:5173) — the NGINX container, WITH the CSP =====
[console.error] Refused to create a worker from 'blob:http://127.0.0.1:5173/e3ad0ddf-…'
               because it violates the following Content Security Policy directive: "worker-src 'self'".
[webgl]   {"available":true,"renderer":"ANGLE (… SwiftShader …)"}      — WebGL was fine
[dom]     {"canvasCount":1,"css":"572x258"}                            — the container had size
[response] (none)                                                     — ZERO /tiles/ requests

===== DIAGNOSTIC (http://127.0.0.1:4173) — vite preview, WITHOUT the CSP =====
[response] 206 http://localhost:8081/tiles/region.pmtiles   (×5)
```

So the causes that were ruled out, by evidence rather than assumption: WebGL was available, the map
container was not zero-height, the style was built inline rather than fetched from a wrong URL, and
the tileserver answered 206. The one thing standing between the app and its tiles was the worker.

The default MapLibre build creates that worker from a `blob:` URL, and every `blob:` is a `blob:` — a
strict `worker-src 'self'` refuses it. Two things about this failure are worth recording: the app
caught the constructor's throw and rendered "La carte nécessite WebGL", which told a driver something
false about their own browser; and the map was silently untested, which is why the defect shipped.

## Decision

- **Use `maplibre-gl/dist/maplibre-gl-csp.js`, not the default build.** It is the same API with a
  worker loaded from a URL the application serves.
- **Serve the worker as a same-origin asset** — imported with Vite's `?url` suffix, so the build
  emits `dist/assets/maplibre-gl-csp-worker-<hash>.js` — and hand it to `maplibre.setWorkerUrl(...)`
  at module scope, before the first map is constructed.
- **`worker-src 'self'` stays exactly as strict as it was.** No `blob:`, no `unsafe-*`, no wildcard.
  The escape hatch the situation invites — adding `blob:` to `worker-src` — is deliberately NOT
  taken: a `blob:` worker is a script the page constructs at runtime, so allowing it makes the
  directive close to meaningless for the one worker we care about.
- **Types** come from `packages/ui`-style re-declaration in `src/map/maplibre-csp.d.ts`
  (`export * from "maplibre-gl"`), because only the default build ships a declaration file and a
  hand-written copy of 13,000 lines would drift on the next version bump.
- **The map must be tested, not just photographed.** The Playwright suite now asserts the canvas is
  present with non-blank pixels, that `/tiles/` answers 200/206, and that the run produced zero
  console errors and zero CSP violation reports, in Arabic and in French.

## Consequences

- The worker file is a 351 KB same-origin asset in the build output, cached as immutable like the
  other hashed assets. It costs one request on the first map render and nothing after that.
- The app's map no longer depends on any runtime-blob behaviour, so the CSP can stay strict and a
  future tightening of `worker-src` does not break the map again.
- A CSP-violating regression in anything else on the page now fails the suite instead of reaching a
  driver — which is the point of asserting the console, not the screenshot.
- The worker URL is bound at import time, so a future refactor that moves map construction must keep
  `setWorkerUrl` before it. The module-scope call and its comment are the guard.
- The fallback sentence no longer claims the browser lacks WebGL (a claim that was false when the
  real cause was our policy); it says the map is not showing and the coordinates still work.
