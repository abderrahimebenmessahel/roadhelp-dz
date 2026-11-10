#!/usr/bin/env bash
# Build the OSRM routing graph from the region-limited extract.
#
# The graph is built from data/maps/region.osm.pbf, which `pnpm maps:download` produced, and it is
# bounded by the launch region's configuration. Self-hosted OSRM only: the public OSRM demo server is
# never used in production (docs/ADR/0011).
#
# OUTPUT: data/maps/car/region.osrm (and its .osrm.* neighbours), served by the `osrm` service in
# compose/docker-compose.yml behind the "maps" profile.

set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
DATA_DIR="$ROOT/data/maps"
OSRM_IMAGE="${OSRM_IMAGE:-osrm/osrm-backend:v5.25.0}"
INPUT="$DATA_DIR/region.osm.pbf"
PROFILE="${OSRM_PROFILE:-car.lua}"

if [ ! -f "$INPUT" ]; then
  echo "missing input: $INPUT" >&2
  echo "run 'pnpm maps:download' first." >&2
  exit 1
fi

# Docker on Windows needs a Windows path for -v. Git Bash passes POSIX paths through unchanged
# unless MSYS converts them, and it does not convert a path that arrives via a variable — so the
# conversion is explicit. Without it the container sees an empty mount and osmium reports
# "Open failed for '/data/...'", which reads like a missing file rather than a path bug.
# Docker Desktop accepts a forward-slash Windows path; what it does NOT accept is a path with a space
# that MSYS has mangled, and it does not accept a path with an escaped space either (that creates a
# stray directory on the host). So the path is passed with forward slashes AND with MSYS path
# conversion disabled for the docker command itself. See also the note in package.json.
MSYS_NO_PATHCONV=1
HOST_DATA_DIR="$(printf '%s' "$DATA_DIR" | tr '\' '/')"

echo "building the OSRM graph with profile=${PROFILE} (this takes a few minutes) ..."

# The profile is used in place, at /opt/car.lua, and NOT copied into the working directory.
# car.lua does `require "lib/set"`, which resolves relative to the profile's own directory (the
# script directory of the profile), so copying just the .lua loses the whole lib/ tree next to it and
# osrm-extract dies with "module 'lib/set' not found". That was a real failure; this comment is why
# the profile is not "tidied" into a subdirectory.
docker run --rm -v "$HOST_DATA_DIR:/data" "$OSRM_IMAGE" bash -c "
  set -euo pipefail
  WORKDIR=/data/car
  mkdir -p \$WORKDIR
  cd \$WORKDIR
  osrm-extract -p /opt/${PROFILE} /data/region.osm.pbf
  osrm-partition /data/region.osrm
  osrm-customize /data/region.osrm
  # osrm-contract is REQUIRED, not optional: without it osrm-routed aborts with
  # "Could not find any metrics for CH in the data" and the whole map pipeline silently produces a
  # graph that cannot answer a route. This line is here because omitting it cost a debugging cycle.
  osrm-contract /data/region.osrm
  echo '--- graph files ---'
  ls -la /data/region.osrm | head -3
  du -sh /data/region.osrm*
"

echo "done: data/maps/car/region.osrm"
echo "start the map services with:"
echo "  docker compose --project-directory . -f compose/docker-compose.yml --env-file .env --profile maps up -d"
