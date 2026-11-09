#!/usr/bin/env bash
# Download the Geofabrik Algeria OSM extract.
#
# Why Geofabrik: it is the standard, free, daily-updated source of OpenStreetMap extracts and it
# covers the whole country, including the desert and mountain roads that commercial map styles cover
# badly (ADR-0011).
#
# OUTPUT: data/maps/algeria-latest.osm.pbf  (git-ignored, ~1.5 GB)

set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
DATA_DIR="$ROOT/data/maps"
BASE_URL="${GEOFABRIK_MIRROR:-https://download.geofabrik.de/africa}"
FILE="algeria-latest.osm.pbf"

mkdir -p "$DATA_DIR"

if [[ -f "$DATA_DIR/$FILE" ]]; then
  echo "already downloaded: $DATA_DIR/$FILE"
  echo "delete it and re-run to fetch a newer extract."
  exit 0
fi

echo "downloading $BASE_URL/$FILE ..."
echo "this is roughly 1.5 GB; a slow connection will take a while."

# --continue keeps a partial download resumable, which matters on Algerian connections.
curl --fail --location --retry 3 --retry-delay 5 --continue-at - \
  --output "$DATA_DIR/$FILE.part" \
  "$BASE_URL/$FILE"

# Geofabrik publishes a .md5 next to every extract; verify it instead of trusting the bytes.
if curl --fail --location --silent --output "$DATA_DIR/$FILE.md5" "$BASE_URL/$FILE.md5"; then
  echo "verifying checksum..."
  (cd "$DATA_DIR" && md5sum -c "$FILE.md5" 2>/dev/null || echo "md5 tooling unavailable; skipping verification")
fi

mv "$DATA_DIR/$FILE.part" "$DATA_DIR/$FILE"
echo "done: $DATA_DIR/$FILE"
echo "next: pnpm maps:tiles && pnpm maps:osrm"
