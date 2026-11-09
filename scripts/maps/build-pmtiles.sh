#!/usr/bin/env bash
# Build vector tiles (PMTiles) for Algeria from the Geofabrik extract.
#
# PMTiles, not MBTiles: it is a single static file that our own server (or MinIO) can serve with
# range requests, so the customer PWA can cache a whole region offline without a tile API account.
#
# Requires: the PBF from `pnpm maps:download`, and `tippecanoe` installed.
#   Ubuntu/WSL: sudo apt install tippecanoe
#   macOS:      brew install tippecanoe
# OUTPUT: data/maps/algeria.pmtiles  (git-ignored)

set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
DATA_DIR="$ROOT/data/maps"
INPUT="$DATA_DIR/algeria-latest.osm.pbf"
OUTPUT="$DATA_DIR/algeria.pmtiles"

if [[ ! -f "$INPUT" ]]; then
  echo "missing input: $INPUT"
  echo "run 'pnpm maps:download' first."
  exit 1
fi

if ! command -v tippecanoe >/dev/null 2>&1; then
  echo "tippecanoe not found."
  echo "  Ubuntu/WSL: sudo apt install tippecanoe"
  echo "  macOS:      brew install tippecanoe"
  echo "Recorded in docs/KNOWN-LIMITS.md: tiles cannot be built on this machine until it is installed."
  exit 1
fi

echo "building PMTiles from $(basename "$INPUT") ..."

tippecanoe \
  --output="$OUTPUT" \
  --force \
  --read-parallel \
  --layer ocean --layer landcover --layer waterway --layer landuse --layer place \
  --maximum-zoom=14 \
  --minimum-zoom=2 \
  --drop-densest-as-needed \
  --extend-zooms-if-still-dropping \
  "$INPUT"

echo "done: $OUTPUT ($(du -h "$OUTPUT" | cut -f1))"
echo "the customer PWA caches a region of this file; see ADR-0011 and docs/ARCHITECTURE.md §8"
