#!/usr/bin/env bash
# Derive the launch region's real geometry from the OSM data, and check it against what is committed.
#
# WHY THIS EXISTS: the region's bounding box used to be computed from the wilaya CENTRES, which
# produced two discs around two cities while calling itself "the Sétif and Bordj Bou Arreridj
# wilayas". A driver who broke down on a wilaya edge was outside a region that claimed to cover their
# wilaya. This script reads the ACTUAL administrative boundaries and reports the boxes they produce.
#
# WHAT IT READS (each of these was a wrong idea that took a run to discover):
#   - the wilayas by ISO3166-2 (DZ-19 / DZ-34), not by name: OSM spells it "Setif" in name:en and
#     "Sétif" in name:fr, and only two of Algeria's wilaya relations carry a "Wilaya de …" name at all.
#   - the A1 by `highway=motorway` AND `ref=A1`, not `ref=A1` alone: `ref=A1` also matches airport
#     taxiways (aeroway=taxiway) across the whole country, and a box that contains taxiways from In
#     Salah to Annaba is not a launch region.
#
# USAGE
#   bash scripts/maps/wilaya-boxes.sh            # derive, and DIFF against the committed values
#   bash scripts/maps/wilaya-boxes.sh --write    # re-derive and overwrite scripts/maps/launch-region.json
#
# Requires the Geofabrik extract at data/maps/algeria-latest.osm.pbf (`pnpm maps:download`) and Docker.

set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
DATA_DIR="$ROOT/data/maps"
SCRATCH="$ROOT/.scratch/launch-region"
OSMIUM_IMAGE="${OSMIUM_IMAGE:-debian:12-slim}"
COMMITTED="$ROOT/scripts/maps/launch-region.json"

if [ ! -f "$DATA_DIR/algeria-latest.osm.pbf" ]; then
  echo "missing input: $DATA_DIR/algeria-latest.osm.pbf" >&2
  echo "run 'pnpm maps:download' first." >&2
  exit 1
fi

WRITE=0
for argument in "$@"; do
  case "$argument" in
    --write) WRITE=1 ;;
    *) echo "unknown argument: $argument" >&2; exit 2 ;;
  esac
done

mkdir -p "$SCRATCH"

# Docker on Windows needs a Windows path for -v, and Git Bash does not convert a path that arrives
# via a variable — so the conversion is explicit and the space in "Ana Hna" is left alone (an escaped
# space creates a stray directory on the host; recorded because it happened).
MSYS_NO_PATHCONV=1
HOST_DATA_DIR="$(printf '%s' "$DATA_DIR" | tr '\\' '/')"
HOST_SCRATCH_DIR="$(printf '%s' "$SCRATCH" | tr '\\' '/')"

echo "exporting the wilaya boundaries and the A1 motorway from the extract ..."
docker run --rm -v "$HOST_DATA_DIR:/data:ro" -v "$HOST_SCRATCH_DIR:/out" "$OSMIUM_IMAGE" bash -c "
  set -euo pipefail
  apt-get update -qq >/dev/null 2>&1
  apt-get install -y --no-install-recommends osmium-tool >/dev/null 2>&1
  osmium tags-filter /data/algeria-latest.osm.pbf r/ISO3166-2=DZ-19 r/ISO3166-2=DZ-34 \
    -o /out/wilayas.osm.pbf --overwrite
  osmium export /out/wilayas.osm.pbf -o /out/wilayas.geojsonseq --overwrite -f geojsonseq
  osmium tags-filter /data/algeria-latest.osm.pbf w/highway=motorway w/ref=A1 \
    -o /out/a1.osm.pbf --overwrite
  osmium export /out/a1.osm.pbf -o /out/a1.geojsonseq --overwrite -f geojsonseq
"

echo "deriving the boxes ..."
if [ "$WRITE" = "1" ]; then
  node "$ROOT/scripts/maps/derive-region.mjs" "$SCRATCH" --write
  echo "wrote $COMMITTED"
  echo "next: copy the numbers into DEFAULT_LAUNCH_REGION.areas in packages/shared/src/region.ts"
  exit 0
fi

node "$ROOT/scripts/maps/derive-region.mjs" "$SCRATCH" > "$SCRATCH/derived.json"

echo "=== derived from the extract on disk ==="
cat "$SCRATCH/derived.json"
echo "=== committed values (scripts/maps/launch-region.json) ==="
if [ -f "$COMMITTED" ]; then
  cat "$COMMITTED"
else
  echo "(no committed values yet — run 'bash scripts/maps/wilaya-boxes.sh --write')"
  exit 1
fi

# Compare only the geometry, not the date: re-deriving on a newer extract SHOULD change the date.
node - "$SCRATCH/derived.json" "$COMMITTED" <<'NODE'
const fs = require("node:fs");
const derived = JSON.parse(fs.readFileSync(process.argv[2], "utf8"));
const committed = JSON.parse(fs.readFileSync(process.argv[3], "utf8"));
const geometryOf = (value) => JSON.stringify({ wilayaBoxes: value.wilayaBoxes, corridor: value.corridor, union: value.union });
const a = geometryOf(derived);
const b = geometryOf(committed);
if (a === b) {
  process.stdout.write("launch-region: the derived geometry matches what is committed\n");
  process.exit(0);
}
process.stderr.write(
  "launch-region: DRIFT — the geometry derived from the extract differs from what is committed.\n" +
    "  derived:  " + a.slice(0, 400) + "\n" +
    "  committed: " + b.slice(0, 400) + "\n" +
    "If the extract is newer than the committed values, re-derive with --write and update\n" +
    "packages/shared/src/region.ts; if not, the extract changed underneath us.\n",
);
process.exit(1);
NODE
