#!/usr/bin/env bash
# A smoke test that proves `docker compose up` actually brings the stack up.
#
# This is part of `verify:full`. It is intentionally NOT part of `verify:quick`, which must stay fast
# and Docker-free (docs/TEST-STRATEGY.md §2).
#
# It fails loudly when Docker is unavailable, and records that fact in docs/KNOWN-LIMITS.md, rather
# than skipping silently and reporting green.

set -uo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
COMPOSE_FILE="$ROOT/compose/docker-compose.yml"

if [[ ! -f "$COMPOSE_FILE" ]]; then
  echo "compose file missing: $COMPOSE_FILE" >&2
  exit 1
fi

if [[ ! -f "$ROOT/.env" ]]; then
  cp "$ROOT/.env.example" "$ROOT/.env"
  echo "created .env from .env.example"
fi

if ! command -v docker >/dev/null 2>&1; then
  echo "compose-smoke: docker is not installed on this machine." >&2
  echo "  every docker-compose / integration / e2e check is therefore unverified." >&2
  echo "  see docs/KNOWN-LIMITS.md KL-01 for the exact commands that were attempted." >&2
  exit 1
fi

if ! docker info >/dev/null 2>&1; then
  echo "compose-smoke: the docker daemon is not reachable (Docker Desktop not started?)." >&2
  echo "  see docs/KNOWN-LIMITS.md KL-01." >&2
  exit 1
fi

cd "$ROOT"
echo "compose-smoke: bringing up the data layer (postgres, redis, minio) ..."
docker compose -f "$COMPOSE_FILE" --env-file .env up -d postgres redis minio minio-init

wait_healthy() {
  local service="$1" attempts="${2:-40}" delay="${3:-3}"
  for ((i = 1; i <= attempts; i++)); do
    local state
    state="$(docker compose -f "$COMPOSE_FILE" --env-file .env ps --format json "$service" 2>/dev/null \
      | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{try{const o=JSON.parse(s||"[]");const r=Array.isArray(o)?o[0]:o;console.log((r&&r.Health)||"")}catch{console.log("")}})' 2>/dev/null || echo "")"
    if [[ "$state" == "healthy" ]]; then
      echo "compose-smoke: $service is healthy"
      return 0
    fi
    sleep "$delay"
  done
  echo "compose-smoke: $service did not become healthy" >&2
  docker compose -f "$COMPOSE_FILE" --env-file .env logs --tail 40 "$service" >&2
  return 1
}

status=0
wait_healthy postgres 60 3 || status=1
wait_healthy redis 20 3 || status=1
wait_healthy minio 30 3 || status=1

if [[ $status -ne 0 ]]; then
  echo "compose-smoke: FAILED" >&2
  exit 1
fi

echo "compose-smoke: postgres, redis and minio are healthy"
echo "compose-smoke: PASS"
exit 0
