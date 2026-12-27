# Third-party licences and attributions

RoadHelp DZ is distributed under the Apache License 2.0 (see `LICENSE`). This file records the
third-party components, data sources and licence texts that must travel with redistributions.

## Map data and map pipeline

### OpenStreetMap data

Map data used by RoadHelp DZ comes from **OpenStreetMap**:

> © OpenStreetMap contributors

OpenStreetMap data is available under the **Open Database License (ODbL) 1.0**:
<https://opendatacommons.org/licenses/odbl/1-0/>. Attribution guidance:
<https://www.openstreetmap.org/copyright>.

The repository does **not** commit OSM extracts, OSRM graphs, tiles or glyph ranges. Developers fetch
them locally with `pnpm maps:download` and build them with `pnpm maps:osrm`, `pnpm maps:tiles` and
`pnpm maps:glyphs`. Any redistribution of derived map data must keep the OSM attribution and comply
with ODbL 1.0 (including the share-alike terms for derivative databases).

### Geofabrik

The Algeria extract is downloaded from **Geofabrik GmbH**:
<https://download.geofabrik.de/africa/algeria.html>. The extracts are derived from OpenStreetMap data
© OpenStreetMap contributors under ODbL 1.0. Geofabrik's own service and website terms apply to the
download service; the data licence is ODbL 1.0.

## Bundled map and UI software

### MapLibre GL JS 4.7.1 and @maplibre/maplibre-react-native 10.4.2

Licensed under the **BSD 3-Clause License**:

> Copyright (c) 2023, MapLibre contributors
>
> Redistribution and use in source and binary forms, with or without modification, are permitted
> provided that the following conditions are met:
>
> 1. Redistributions of source code must retain the above copyright notice, this list of conditions
>    and the following disclaimer.
> 2. Redistributions in binary form must reproduce the above copyright notice, this list of
>    conditions and the following disclaimer in the documentation and/or other materials provided
>    with the distribution.
> 3. Neither the name of the copyright holder nor the names of its contributors may be used to
>    endorse or promote products derived from this software without specific prior written
>    permission.
>
> THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS "AS IS" AND ANY EXPRESS OR
> IMPLIED WARRANTIES, INCLUDING, BUT NOT LIMITED TO, THE IMPLIED WARRANTIES OF MERCHANTABILITY AND
> FITNESS FOR A PARTICULAR PURPOSE ARE DISCLAIMED. IN NO EVENT SHALL THE COPYRIGHT HOLDER OR
> CONTRIBUTORS BE LIABLE FOR ANY DIRECT, INDIRECT, INCIDENTAL, SPECIAL, EXEMPLARY, OR CONSEQUENTIAL
> DAMAGES (INCLUDING, BUT NOT LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR SERVICES; LOSS OF USE,
> DATA, OR PROFITS; OR BUSINESS INTERRUPTION) HOWEVER CAUSED AND ON ANY THEORY OF LIABILITY, WHETHER
> IN CONTRACT, STRICT LIABILITY, OR TORT (INCLUDING NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT
> OF THE USE OF THIS SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.

### mapbox-gl-rtl-text

Bundled as `apps/web-customer/public/rtl/mapbox-gl-rtl-text.min.js` and
`apps/web-admin/public/rtl/mapbox-gl-rtl-text.min.js` under the **BSD 2-Clause License** (with ICU
terms for the derived Unicode data). The complete notice — including the ICU copyright and
permission notice — is retained verbatim beside each bundle as `LICENSE-MAPBOX-RTL-TEXT.txt`.

> mapbox-gl-rtl-text copyright (c) 2017 Mapbox.

### PMTiles 3.0.4

Licensed under the **BSD 3-Clause License**; the standard BSD 3-Clause text above applies, with the
copyright held by the PMTiles contributors. The package is used by both web apps to read the local
`.pmtiles` archive over HTTP range requests.

## Fonts

### Noto Naskh Arabic Regular

`data/maps/fonts/NotoNaskhArabic-Regular.ttf` is licensed under the **SIL Open Font License 1.1**:

> Copyright 2018 The Noto Project Authors (github.com/googlei18n/noto-fonts)

The complete licence text is retained at `data/maps/fonts/OFL-1.1.txt`, and the font README is at
`data/maps/fonts/README.md`. Glyph PBF ranges generated from the font (`pnpm maps:glyphs`) are
derived from OFL font software and remain subject to OFL 1.1.

## Dependency licence scan

The reproducible scan is `pnpm license:scan` (`node scripts/verify/license-scan.mjs`), which reads
the installed workspace via `pnpm licenses list --json` and classifies every package against the
Apache-2.0 distribution policy. Result on **2026-12-27** (527 installed packages, including
development and build dependencies):

| Licence                                       | Packages |
| --------------------------------------------- | -------: |
| MIT                                           |      386 |
| Apache-2.0                                    |       69 |
| ISC                                           |       27 |
| BSD-3-Clause                                  |       17 |
| BSD-2-Clause                                  |       16 |
| BlueOak-1.0.0                                 |        5 |
| MPL-2.0                                       |        3 |
| (MIT OR CC0-1.0)                              |        1 |
| 0BSD                                          |        1 |
| MIT-0                                         |        1 |
| Python-2.0                                    |        1 |
| **Incompatible licences (GPL/AGPL/copyleft)** |    **0** |
| **Unknown or missing licences**               |    **0** |

Notes:

- **MPL-2.0 (3 packages):** `axe-core@4.10.3` (dev/test accessibility tooling),
  `lightningcss@1.27.0` and its Windows binary (build-time CSS tooling used by Vite). MPL-2.0 is a
  file-level weak copyleft licence; the packages are unmodified, their notices are retained, and
  they are not linked into the shipped runtime as a combined work. If a future build starts
  shipping modified MPL files, publish those file-level sources as required by MPL-2.0 §3.
- **Legacy identifier:** `parse-cache-control@1.0.1` declares `BSD`; its `LICENSE` text was read and
  verified to be BSD-3-Clause. It is a dev/test transitive dependency.
- No package uses GPL, AGPL, LGPL, SSPL, BUSL, CC-BY-SA, EUPL or OSL, and none has a missing or
  unparseable licence.
- Container images referenced by `compose/docker-compose.yml` (PostgreSQL/PostGIS, Redis, OSRM,
  Prometheus, Grafana, nginx, tile servers) are downloaded from their upstream registries and are
  not redistributed by this repository. Their own licences apply if someone republishes them.

To re-run and machine-read the result:
`node scripts/verify/license-scan.mjs --json`.
