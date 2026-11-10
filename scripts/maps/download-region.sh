#!/usr/bin/env bash
# Build an OpenStreetMap extract limited to the launch region, and the OSRM graph from it.
#
# The bounding box is CONFIGURATION: it is computed by scripts/maps/bbox.cjs from
# DEFAULT_LAUNCH_REGION in packages/shared, so changing the pilot region re-bounds the extract, the
# tiles, the OSRM graph and the simulator together. No coordinate is written in this file.
#
# Why this shape, recorded because each attempt failed first:
#   - Overpass API (the usual way to fetch a bbox-limited extract) returns HTTP 406 from this
#     network, and every mirror is unreachable — recorded in docs/KNOWN-LIMITS.md KL-28.
#   - BBBike serves bbox extracts but requires an email round-trip, so it cannot be scripted.
#   - So the country extract comes from Geofabrik and is clipped to the region's bbox with osmium,
#     which runs in a throwaway Debian container (Alpine does not package osmium-tool).
#
# OUTPUT: data/maps/region.osm.pbf  (git-ignored), then data/maps/car/region.osrm via OSRM.

set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
DATA_DIR="$ROOT/data/maps"
BBOX_SCRIPT="$ROOT/scripts/maps/bbox.cjs"
OSMIUM_IMAGE="${OSMIUM_IMAGE:-debian:bookworm-slim}"
OSRM_IMAGE="${OSRM_IMAGE:-osrm/osrm-backend:v5.25.0}"
GEO="https://download.geofabrik.de/africa/algeria-latest.osm.pbf"

mkdir -p "$DATA_DIR"

BBOX="$(node "$BBOX_SCRIPT" bbox-only)"
echo "launch region bbox: $BBOX (from packages/shared DEFAULT_LAUNCH_REGION)"

# The osmium bbox option is "left,bottom,right,top" — which is what bbox.cjs prints.
OSMIUM_BBOX="$BBOX"

if [ ! -f "$DATA_DIR/algeria-latest.osm.pbf" ]; then
  echo "downloading the Geofabrik Algeria extract (~1.5 GB, this takes a while) ..."
  curl --fail --location --retry 3 --retry-delay 5 --continue-at - \
    --output "$DATA_DIR/algeria-latest.osm.pbf" "$GEO"
  echo "downloaded $(wc -c < "$DATA_DIR/algeria-latest.osm.pbf") bytes"
else
  echo "reusing the already-downloaded $(wc -c < "$DATA_DIR/algeria-latest.osm.pbf")-byte extract"
fi

echo "clipping the extract to the launch region with osmium ..."

# The data directory is mounted into the container. On Windows, Docker Desktop accepts a Windows path
# for -v, so the path is passed through unchanged; on Git Bash the MSYS path is converted.
# Docker on Windows needs a Windows path for -v. Git Bash passes POSIX paths through unchanged
# unless MSYS converts them, and it does not convert a path that arrives via a variable — so the
# conversion is explicit. Without it the container sees an empty mount and osmium reports
# "Open failed for '/data/...'", which reads like a missing file rather than a path bug.
MSYS_NO_PATHCONV=1
HOST_DATA_DIR="$(printf '%s' "$DATA_DIR" | tr '\' '/')"

docker run --rm -v "$HOST_DATA_DIR:/data" "$OSMIUM_IMAGE" bash -c "
  set -euo pipefail
  apt-get update -qq >/dev/null 2>&1
  DEBIAN_FRONTEND=noninteractive apt-get install -y -qq osmium-tool >/dev/null 2>&1
  osmium extract --overwrite -b ${OSMIUM_BBOX} /data/algeria-latest.osm.pbf -o /data/region.osm.pbf --strategy=smart
  osmium fileinfo -e /data/region.osm.pbf | head -20
"

REGION_BYTES="$(wc -c < "$DATA_DIR/region.osm.pbf")"
echo "region extract: $DATA_DIR/region.osm.pbf (${REGION_BYTES} bytes)"
echo "next: pnpm maps:osrm"
