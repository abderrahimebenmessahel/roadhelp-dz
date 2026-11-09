#!/usr/bin/env bash
# Run the load test.
#
# k6 is a native binary and does not come from pnpm, so this script checks for it and fails loudly
# with the install command instead of skipping silently (ADR-0009, docs/TEST-STRATEGY.md §9).
#
# Load results are machine-dependent. The phase report must state the machine and the raw numbers —
# never a conclusion such as "fast enough".

set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
SCRIPT="${1:-$ROOT/scripts/load/scenarios/dispatch.js}"
BASE_URL="${K6_BASE_URL:-http://localhost:4000}"

if [[ ! -f "$SCRIPT" ]]; then
  echo "k6 script missing: $SCRIPT" >&2
  exit 1
fi

if ! command -v k6 >/dev/null 2>&1; then
  echo "k6 not found." >&2
  echo "  Ubuntu/WSL: sudo apt install k6  (or see https://k6.io/docs/get-started/installation/)" >&2
  echo "  macOS:      brew install k6" >&2
  echo "recorded in docs/KNOWN-LIMITS.md: no load-test numbers exist for this project." >&2
  exit 1
fi

if [[ "$BASE_URL" == http://localhost:4000 ]]; then
  if ! curl -fsS "$BASE_URL/v1/health/live" >/dev/null 2>&1; then
    echo "the API is not reachable at $BASE_URL" >&2
    echo "run 'pnpm infra:up' (and Phase 1 for the API itself) before a load test." >&2
    exit 1
  fi
fi

echo "k6: running $(basename "$SCRIPT") against $BASE_URL"
echo "k6: VUs and duration are read from the script itself, not guessed here."

k6 run --summary-export="$ROOT/scripts/load/last-run.json" "$SCRIPT"

cat <<'NOTE'

Report these numbers verbatim, with the machine they came from:
  http_req_duration p(50)/p(95)/p(99), http_req_failed, iterations, vus_max
A conclusion like "fast" is not evidence. See docs/TEST-STRATEGY.md.
NOTE
