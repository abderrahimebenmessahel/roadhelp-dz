#!/usr/bin/env bash
# Build the launch region's PMTiles with PLANETILER, not with a hand-written clipper.
#
# WHY PLANETILER: the hand-written builder (scripts/maps/build-pmtiles.mjs, now deleted) produced an
# archive whose roads were fragments. Two defects caused it: a road segment that crossed a tile edge
# was projected to `[NaN, NaN]` at the outside vertex and dropped from BOTH tiles it crossed, and the
# class vocabulary omitted the `*_link` ramp classes, so a motorway ramp existed in OSM and in OSRM's
# route but not on the map. A tiler is exactly the kind of program that should not be hand-written:
# Planetiler is a proven open-source implementation of the OpenMapTiles schema and does the clipping,
# generalization, class vocabulary and water/boundary layers correctly, offline, for free.
#
# WHAT IS PINNED: the image DIGEST, not the tag. `latest` is rebuilt upstream; a digest is the exact
# bytes this archive was built with. The auxiliary sources (water polygons, lake centerlines,
# Natural Earth) are cached under `data/maps/sources/`, so a rebuild after the first is offline.
#
# LICENCES: the tiles are produced work of OpenStreetMap (ODbL) and must credit
# "© OpenMapTiles © OpenStreetMap contributors" — the style does. Natural Earth is public domain;
# water polygons and lake centerlines are ODbL. See data/maps/README.md.
#
# USAGE: bash scripts/maps/build-planetiler.sh
# REQUIRES: data/maps/region.osm.pbf (scripts/maps/download-region.sh) and Docker.

set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
DATA_DIR="$ROOT/data/maps"
OSM_INPUT="$DATA_DIR/region.osm.pbf"

# The same bbox the extract and the OSRM graph use (scripts/maps/download-region.sh derives it from
# the wilaya relations and the A1 corridor; this is its envelope). Planetiler clips to it, so the
# archive carries the launch region rather than every tile its auxiliary sources touch.
BOUNDS="3.733793,35.390504,6.356484,36.87848"

PLANETILER_IMAGE="${PLANETILER_IMAGE:-ghcr.io/onthegomap/planetiler@sha256:7a3ca3b49e8726753f65348fef6ea54a3362057b363ae0ec1ab5fc384043cd5b}"
HEAP="${PLANETILER_HEAP:--Xmx3g}"

if [ ! -f "$OSM_INPUT" ]; then
  echo "missing input: $OSM_INPUT" >&2
  echo "run 'pnpm maps:download' first." >&2
  exit 1
fi

# Docker on Windows needs a Windows path for -v. Git Bash does not convert a path that arrives via a
# variable (see build-osrm-graph.sh); without this the container sees an empty mount and Planetiler
# reports a missing .osm.pbf that is right there.
#
# EXPORTED, not merely assigned: MSYS rewrites the ARGUMENT `/data/region.osm.pbf` unless
# MSYS_NO_PATHCONV is in the ENVIRONMENT of the `docker` process, and a bare shell assignment is not
# exported. The first run of this script failed exactly that way — the container was handed
# `C:/Program Files/Git/data/region.osm.pbf`.
export MSYS_NO_PATHCONV=1
HOST_DATA_DIR="$(printf '%s' "$DATA_DIR" | tr '\\' '/')"

mkdir -p "$DATA_DIR/tiles" "$DATA_DIR/sources"
echo "building the region tiles with ${PLANETILER_IMAGE}"
echo "input:  $OSM_INPUT ($(du -h "$OSM_INPUT" | cut -f1))"
echo "bounds: $BOUNDS"

START=$(date +%s)
docker run --rm \
  -e JAVA_TOOL_OPTIONS="$HEAP" \
  -v "${HOST_DATA_DIR}:/data" \
  "$PLANETILER_IMAGE" \
  --osm-path=/data/region.osm.pbf \
  --bounds="$BOUNDS" \
  --output=/data/tiles/region.pmtiles \
  --force
END=$(date +%s)

echo "built in $((END - START))s: $(du -h "$DATA_DIR/tiles/region.pmtiles" | cut -f1)"
echo "next: pnpm maps:tiles:verify"
