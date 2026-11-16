#!/usr/bin/env bash
#
# Generates the map's SDF glyph ranges from the committed OFL fonts.
#
#   $ pnpm maps:glyphs
#
# WHY A CONTAINER: `fontnik` — the generator every map renderer uses for this, the same tool
# `glyph-pbf-composite` wraps — ships prebuilt NATIVE binaries for darwin and linux only. This
# repository is developed on Windows, where there is no prebuild, and the alternatives are a native
# build toolchain (node-gyp plus a compiler chain) or a hand-written signed-distance-field
# rasteriser. Neither belongs in a repository whose rule is "boring and free only, locally runnable"
# (AGENTS.md §3). So the generator runs in the same Debian image the rest of this repo's toolchain
# already uses, and it runs identically on any host with Docker.
#
# The fonts are committed (data/maps/fonts/, OFL-1.1, licence recorded in that directory), so this
# needs no network for the fonts. It does fetch `fontnik` from npm inside the container, which is the
# one dependency the map label pipeline cannot avoid — a glyph generator is not something to write.

set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
IMAGE="node:22-bookworm"   # Debian/glibc: fontnik's linux-x64 prebuild will not load on Alpine/musl.
FONTS="$ROOT/data/maps/fonts"
OUT="$ROOT/data/maps/tiles/glyphs"

# The generator names the fonts it needs, so the check here is only that the directory the licence
# describes is present — the generator itself fails loudly (and names the file) if one is missing.
if [ ! -f "$FONTS/OFL-1.1.txt" ] || [ ! -f "$FONTS/README.md" ]; then
  echo "maps:glyphs: data/maps/fonts/ is missing its licence record; see that directory's README." >&2
  exit 1
fi
if [ -z "$(find "$FONTS" -name '*.ttf' -print -quit)" ]; then
  echo "maps:glyphs: no .ttf font in data/maps/fonts/." >&2
  exit 1
fi

mkdir -p "$OUT"

# The generator itself is committed rather than written into the container, so the ranges it produces
# can be read, reviewed and changed like any other code.
#
# The npm install happens in its OWN directory inside the container, NOT in the mounted repository:
# `npm i fontnik` with the repo as the working directory adds fontnik to the repository's root
# package.json and writes a package-lock.json, which is how the first version of this script
# silently changed the repository it was generating into — and invalidated the Docker deps layer for
# every later image build. `cp` into the tools directory, and `require("fontnik")` resolves from
# the script's own location.
#
# `pwd -W` gives the Windows form of the path, and MSYS_NO_PATHCONV=1 stops the shell from rewriting
# the container-side paths into `C:/Program Files/Git/...` — both were found the hard way in this
# repository (KNOWN-LIMITS KL-35 for the Windows quirks that cost real time here).
WINDOWS_ROOT="$(cd "$ROOT" && pwd -W)"
MSYS_NO_PATHCONV=1 docker run --rm \
  -v "${WINDOWS_ROOT}:/repo" \
  "$IMAGE" \
  sh -c "mkdir -p /glyphtools && cd /glyphtools && \
         npm init -y >/dev/null 2>&1 && \
         npm i fontnik@0.7.7 >/dev/null 2>&1 && \
         cp /repo/scripts/maps/glyph-ranges.cjs /glyphtools/glyph-ranges.cjs && \
         node /glyphtools/glyph-ranges.cjs"

echo "maps:glyphs: wrote the glyph ranges to $OUT"
find "$OUT" -name '*.pbf' | sort | head -20