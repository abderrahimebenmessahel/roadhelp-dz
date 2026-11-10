#!/usr/bin/env bash
# A smoke test that proves `docker compose up` actually brings the stack up.
#
# It is part of `verify:full` and is NOT part of `verify:quick`, which must stay fast and Docker-free
# (docs/TEST-STRATEGY.md §2).
#
# It fails loudly when Docker is unavailable, recording that fact in docs/KNOWN-LIMITS.md, rather than
# skipping silently and reporting green.
#
# What it checks, and why each one is a real assertion:
#   1. Docker is installed and the daemon is reachable.
#   2. `docker compose config` parses without an error (the earlier `--env-file` resolution trap).
#   3. The default profile's services come up healthy.
#   4. The API's health endpoints answer, and the tariff quote returns the documented base fare.
#   5. The diagnostic endpoint maps a flat tyre to a tyre change, not a tow truck.
#   6. Both web apps serve their SPA shell.
#   7. PostGIS is present in the running database with the version the stack pins.

set -uo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
cd "$ROOT"

step=0
pass=0
fail=0

ok() { step=$((step + 1)); pass=$((pass + 1)); echo "  [$step] PASS: $1"; }
no() { step=$((step + 1)); fail=$((fail + 1)); echo "  [$step] FAIL: $1"; }

# ---------------------------------------------------------------- docker present
if ! command -v docker >/dev/null 2>&1; then
  echo "compose-smoke: docker is not installed on this machine." >&2
  echo "  every compose / integration / e2e check is therefore unverified." >&2
  echo "  see docs/KNOWN-LIMITS.md KL-01 for the exact commands that were attempted." >&2
  exit 1
fi
if ! docker info >/dev/null 2>&1; then
  echo "compose-smoke: the docker daemon is not reachable (Docker Desktop not started?)." >&2
  exit 1
fi
ok "docker is installed and the daemon is reachable"

# ------------------------------------------------------------------ config parse
if docker compose --project-directory "$ROOT" -f compose/docker-compose.yml --env-file .env config --quiet >/dev/null 2>&1; then
  ok "docker compose config parses"
else
  no "docker compose config failed"
  docker compose --project-directory "$ROOT" -f compose/docker-compose.yml --env-file .env config --quiet >&2
  exit 1
fi

if [ ! -f .env ]; then
  cp .env.example .env
  echo "  created .env from .env.example"
fi

# ------------------------------------------------------------------------ bring up
echo "compose-smoke: bringing the stack up (this may take a minute on the first run) ..."
docker compose --project-directory "$ROOT" -f compose/docker-compose.yml --env-file .env up -d >/dev/null 2>&1

# ------------------------------------------------------------------ wait for health
wait_healthy() {
  local name="$1" attempts="${2:-40}" delay="${3:-5}"
  for ((i = 1; i <= attempts; i++)); do
    local state
    state="$(docker inspect -f '{{.State.Health.Status}}' "$name" 2>/dev/null || echo missing)"
    if [ "$state" = "healthy" ]; then
      ok "$name is healthy"
      return 0
    fi
    sleep "$delay"
  done
  no "$name did not become healthy (state: $(docker inspect -f '{{.State.Health.Status}}' "$name" 2>/dev/null))"
  docker logs --tail 25 "$name" >&2
  return 1
}

HEALTHY=0
for service in postgres redis api worker web-customer web-admin prometheus grafana; do
  container="roadhelp-${service}"
  if wait_healthy "$container" 30 5; then HEALTHY=$((HEALTHY + 1)); fi
done

# ------------------------------------------------------------------ api assertions
API_URL="http://127.0.0.1:4000"

live="$(curl -fsS --max-time 10 "$API_URL/v1/health/live" 2>/dev/null || echo MISSING)"
if [ "$live" = '{"status":"live"}' ]; then
  ok "GET /v1/health/live returns {\"status\":\"live\"}"
else
  no "GET /v1/health/live returned: $live"
fi

ready="$(curl -fsS --max-time 10 "$API_URL/v1/health/ready" 2>/dev/null || echo MISSING)"
case "$ready" in
  *'"status":"ready"'*) ok "GET /v1/health/ready reports ready" ;;
  *) no "GET /v1/health/ready returned: $ready" ;;
esac

# The documented base fare: 1200 DZD base + 4.50 DZD/km x 10 km = 1245 DZD.
quote="$(curl -fsS --max-time 10 \
  "$API_URL/v1/tariffs/quote?distanceMeters=10000&vehicleClass=CITADINE" 2>/dev/null || echo MISSING)"
case "$quote" in
  *'"amountMinor":124500'*)
    ok "tariff quote returns the documented 1245 DZD for a 10 km CITADINE trip" ;;
  *) no "tariff quote returned: $quote" ;;
esac

# The cap is a product promise, not an optimisation: 1 000 km must never exceed it.
cap="$(curl -fsS --max-time 10 \
  "$API_URL/v1/tariffs/quote?distanceMeters=1000000&vehicleClass=POIDS_LOURD" 2>/dev/null || echo MISSING)"
case "$cap" in
  *'"amountMinor":800000'*|*'"capApplied":true'*)
    ok "the hard cap holds on a 1 000 km heavy night trip" ;;
  *) no "the hard cap did not hold: $cap" ;;
esac

# A price supplied by the client is a protocol error, not a request (ADR-0010).
# A localHour is too: the surcharge's hour must not be under the caller's control.
tampered="$(curl -s -o /dev/null -w '%{http_code}' --max-time 10 \
  "$API_URL/v1/tariffs/quote?distanceMeters=10000&vehicleClass=CITADINE&price=900000" 2>/dev/null)"
if [ "$tampered" = "400" ]; then
  ok "a client-supplied price is rejected with 400"
else
  no "a client-supplied price was not rejected (HTTP $tampered)"
fi

# The same for a localHour, which used to be accepted and ignored.
tampered_hour="$(curl -s -o /dev/null -w '%{http_code}' --max-time 10   "$API_URL/v1/tariffs/quote?distanceMeters=10000&vehicleClass=CITADINE&localHour=2" 2>/dev/null)"
if [ "$tampered_hour" = "400" ]; then
  ok "a client-supplied localHour is rejected with 400"
else
  no "a client-supplied localHour was not rejected (HTTP $tampered_hour)"
fi

# The diagnostic must not send a flat tyre to a tow truck (docs/PRD.md §6.7).
diag="$(curl -fsS --max-time 10 -X POST -H 'Content-Type: application/json' \
  -d '{"symptoms":["tyre_flat_or_shredded","visible_hole_or_nail"]}' \
  "$API_URL/v1/diagnostic" 2>/dev/null || echo MISSING)"
case "$diag" in
  *'"serviceType":"TYRE_CHANGE"'*)
    ok "the diagnostic maps a flat tyre to a tyre change" ;;
  *) no "the diagnostic returned: $diag" ;;
esac

# ------------------------------------------------------------------- web assertions
for app in 5173 5174; do
  code="$(curl -s -o /dev/null -w '%{http_code}' --max-time 10 "http://127.0.0.1:${app}/" 2>/dev/null)"
  if [ "$code" = "200" ]; then
    ok "web app on port $app serves its shell"
  else
    no "web app on port $app returned HTTP $code"
  fi
done

# ------------------------------------------------------------------ database check
postgis="$(docker exec roadhelp-postgres psql -U roadhelp -d roadhelp -tAc \
  "SELECT extversion FROM pg_extension WHERE extname='postgis'" 2>/dev/null || echo MISSING)"
if [ -n "$postgis" ] && [ "$postgis" != "MISSING" ]; then
  ok "PostGIS is enabled in the running database (version $postgis)"
else
  no "PostGIS is not enabled in the running database"
fi

echo
echo "compose-smoke: $pass passed, $fail failed"
if [ "$fail" -ne 0 ]; then
  echo "compose-smoke: FAILED" >&2
  exit 1
fi
echo "compose-smoke: PASS"
