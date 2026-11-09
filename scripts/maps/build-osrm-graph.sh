#!/usr/bin/env bash
# Build the OSRM routing graph for Algeria from the Geofabrik extract.
#
# Self-hosted routing is a hard requirement: the public OSRM demo server is rate-limited to a
# handful of requests and must never be used in production (ADR-0011).
#
# Requires: the PBF from `pnpm maps:download`, and the `osrm-extract` / `osrm-contract` binaries.
#   They ship inside the osrm/osrm-backend Docker image, so the easiest path is:
#     docker run --rm -v "$PWD/data/maps:/data" osrm/osrm-backend:v5.27.1 \
#       osrm-extract -p /opt/car.lua /data/algeria-latest.osm.pbf
#   set OSRM_VIA_DOCKER=1 (the default) to use that path.
# OUTPUT: data/maps/algeria-latest.osrm*  (git-ignored)

set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
DATA_DIR="$ROOT/data/maps"
INPUT="$DATA_DIR/algeria-latest.osm.pbf"
USE_DOCKER="${OSRM_VIA_DOCKER:-1}"
OSRM_IMAGE="${OSRM_IMAGE:-osrm/osrm-backend:v5.27.1}"
PROFILE="${OSRM_PROFILE:-/opt/car.lua}"

if [[ ! -f "$INPUT" ]]; then
  echo "missing input: $INPUT"
  echo "run 'pnpm maps:download' first."
  exit 1
fi

echo "building the OSRM graph from $(basename "$INPUT") ..."
echo "this takes several minutes and about 1 GB of disk."

if [[ "$USE_DOCKER" == "1" ]]; then
  if ! command -v docker >/dev/null 2>&1; then
    echo "docker not found, so the OSRM tools cannot run either."
    echo "recorded in docs/KNOWN-LIMITS.md: routing is unavailable on this machine."
    exit 1
  fi
  docker run --rm \
    -v "$(cygpath -w "$DATA_DIR" 2>/dev/null || echo "$DATA_DIR"):/data" \
    "$OSRM_IMAGE" \
    osrm-extract -p "$PROFILE" "/data/$(basename "$INPUT")"

  docker run --rm \
    -v "$(cygpath -w "$DATA_DIR" 2>/dev/null || echo "$DATA_DIR"):/data" \
    "$OSRM_IMAGE" \
    osrm-contract "/data/$(basename "$INPUT" .osm.pbf).osrm"
else
  command -v osrm-extract >/dev/null 2>&1 || {
    echo "osrm-extract not found"; exit 1;
  }
  osrm-extract -p "$PROFILE" "$INPUT"
  osrm-contract "${INPUT%.osm.pbf}.osrm"
fi

echo "done: data/maps/$(basename "$INPUT" .osm.pbf).osrm"
echo "bring the osrm service up with: docker compose -f compose/docker-compose.yml --env-file .env up -d osrm"
