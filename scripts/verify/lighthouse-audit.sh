#!/usr/bin/env bash
#
# The Phase 3 quality gate, run against the BUILT customer app.
#
#   apps/web-customer must be built first (`pnpm --filter @roadhelp/web-customer run build`),
#   and this script serves it on 127.0.0.1:4173 itself, so it can be run on its own.
#
# TWO Lighthouse versions, on purpose:
#
#   - v12 reports Performance, Accessibility, Best Practices and SEO.
#   - the PWA category and its audits were REMOVED from Lighthouse 12's CLI (the audits that remain
#     are installable-manifest's cousins; `--only-categories=pwa` yields an empty categories object),
#     so the PWA score comes from v11, the last release that reports it. Running both is the honest
#     answer to "what is the PWA score", not a guess at it.
#
# The built app is served from `vite preview` on 127.0.0.1:4173, bound to IPv4 deliberately: the
# defaults resolve `localhost` to ::1 on this machine and the audit then times out against nothing.

set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
PORT="${AUDIT_PORT:-4173}"
OUT="${AUDIT_OUT:-$ROOT/docs/PHASE-REPORTS/lighthouse}"
mkdir -p "$OUT"

cd "$ROOT/apps/web-customer"
pnpm run build >/dev/null
pnpm exec vite preview --port "$PORT" --strictPort --host 127.0.0.1 >/dev/null 2>&1 &
PREVIEW=$!
trap 'kill $PREVIEW 2>/dev/null || true' EXIT
for _ in $(seq 1 30); do
  curl -fsS "http://127.0.0.1:$PORT/" >/dev/null 2>&1 && break
  sleep 1
done

CHROME_FLAGS="--headless=new --no-sandbox --disable-gpu"

printf '== Lighthouse 12: performance, accessibility, best practices, SEO\n'
pnpm --dir "$ROOT" exec lighthouse "http://127.0.0.1:$PORT/" \
  --only-categories=performance,accessibility,best-practices,seo \
  --output=json --output-path="$OUT/v12.json" \
  --chrome-flags="$CHROME_FLAGS" --quiet

printf '== Lighthouse 11: PWA + accessibility\n'
pnpm --dir "$ROOT" dlx lighthouse@11 "http://127.0.0.1:$PORT/" \
  --only-categories=pwa,accessibility \
  --output=json --output-path="$OUT/pwa11.json" \
  --chrome-flags="$CHROME_FLAGS" --quiet

node -e '
const fs = require("node:fs");
const dir = process.argv[1];
const read = (name) => JSON.parse(fs.readFileSync(`${dir}/${name}`, "utf8"));
const show = (label, file) => {
  const report = read(file);
  const scores = Object.entries(report.categories)
    .map(([id, c]) => `${id}=${String(Math.round((c.score ?? 0) * 100))}`)
    .join("  ");
  console.log(`${label.padEnd(10)} ${scores}`);
  const failed = Object.entries(report.audits)
    .filter(([, a]) => a.score !== null && a.score < 1)
    .map(([id]) => id);
  if (failed.length > 0) console.log(`           failing audits: ${failed.join(", ")}`);
};
show("v12", "v12.json");
show("pwa@11", "pwa11.json");
' "$OUT"
