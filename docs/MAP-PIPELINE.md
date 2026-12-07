# The map tile pipeline

Self-hosted vector tiles for the launch region (Sétif + Bordj Bou Arreridj and the A1/A2 corridor).
Nothing here talks to a public tile server at runtime (AGENTS.md §4, ADR-0011): the browser reads one
PMTiles file from our own origin, and the only network the pipeline uses is its BUILD-time inputs —
the Geofabrik extract and the standard auxiliary datasets Planetiler downloads once and caches.

## What builds what

| Stage         | Command                  | What it writes                                                            |
| ------------- | ------------------------ | ------------------------------------------------------------------------- |
| Extract       | `pnpm maps:download`     | `data/maps/algeria-latest.osm.pbf`, clipped to `data/maps/region.osm.pbf` |
| Routing graph | `pnpm maps:osrm`         | `data/maps/region.osrm*`, served by the `osrm` compose service            |
| **Tiles**     | **`pnpm maps:tiles`**    | **`data/maps/tiles/region.pmtiles`**                                      |
| Glyphs        | `pnpm maps:glyphs`       | `data/maps/tiles/glyphs/NotoNaskhArabic/*.pbf`                            |
| Check         | `pnpm maps:tiles:verify` | reads the archive with `pmtiles`' own reader, then over HTTP              |

`pnpm maps:tiles` runs **Planetiler** in Docker, pinned by digest:

```
ghcr.io/onthegomap/planetiler@sha256:7a3ca3b49e8726753f65348fef6ea54a3362057b363ae0ec1ab5fc384043cd5b
```

It builds the **OpenMapTiles** schema from `data/maps/region.osm.pbf`, bounded to
`3.733793,35.390504,6.356484,36.87848` (the same envelope as the extract and the routing graph), into
PMTiles z0–z14. The style (`apps/web-customer/src/map/MapView.tsx`) reads standard OpenMapTiles
layers — `transportation` (with `class`/`ramp`), `place`, `water`, `waterway` — so another
OpenMapTiles-compatible tile set would drop in without a style rewrite.

### Measured on this machine (2026-12-08)

| Run                                                                                              | Time     | Output                               |
| ------------------------------------------------------------------------------------------------ | -------- | ------------------------------------ |
| First build (downloads 48 MB of auxiliary data: water polygons, lake centerlines, Natural Earth) | ≈ 3 min  | 13,355 tiles                         |
| Rebuild with the source cache in `data/maps/sources/`                                            | **43 s** | **57 MB** (`region.pmtiles`, z0–z14) |

Input: `region.osm.pbf`, 86 MB. The build needs `-Xmx3g` and nothing else; it is not a runtime
dependency.

## Why Planetiler, and what was replaced

The Phase 1 tile archive was written by a hand-rolled builder (`build-pmtiles.mjs`, deleted with
this change). It produced an archive that decoded, rendered labels, and failed the only test that
matters — the map a driver uses:

- **Roads were fragments.** `projectRing` projected vertices outside a tile to `[NaN, NaN]` and the
  clipper dropped every segment with a non-finite endpoint, so a road crossing a tile edge vanished
  from BOTH tiles it crossed. The map showed dashes at every tile boundary, worse at low zoom.
- **Whole classes were missing.** The builder's vocabulary omitted the `*_link` ramp classes, while
  the style's own filter named them. OSRM routes along ramps ("Branchement A1-N28"); those parts of
  the route had no road under them at all.
- Measured on the old archive by decoding it along the real OSRM route Sétif → Bordj Bou Arreridj:
  only 63.6 % (z12) / 73.9 % (z13) of points sampled every 500 m had a road within 4 tile pixels. On
  the Planetiler archive the same measurement is 100 % / 95.5 % within 6 pixels, and
  `e2e/map-renders.spec.ts` asserts ≥ 95 % through `map.queryRenderedFeatures` in a real browser.

A tiler is exactly the kind of program that should not be hand-written. Planetiler is the proven,
free, offline-capable implementation of a standard schema, and it does the clipping, class
vocabulary, generalization and water/boundary layers the custom script kept getting wrong.

## Licences and attribution

| Asset                                                         | Licence                  | Where it lands                                           |
| ------------------------------------------------------------- | ------------------------ | -------------------------------------------------------- |
| OpenStreetMap data (Geofabrik extract)                        | ODbL 1.0                 | `region.pmtiles`; attribution required                   |
| OpenMapTiles schema/design                                    | CC-BY 4.0 (OpenMapTiles) | the tile schema; attribution required                    |
| Planetiler                                                    | Apache-2.0               | the build tool (container image, not redistributed)      |
| Natural Earth                                                 | public domain            | boundaries/landcover in the tiles                        |
| Water polygons, lake centerlines (`osmdata.openstreetmap.de`) | ODbL 1.0                 | water layers in the tiles                                |
| Noto Naskh Arabic (glyphs)                                    | SIL OFL 1.1              | `data/maps/tiles/glyphs/`, licence in `data/maps/fonts/` |
| ICU RTL text plugin                                           | BSD-2-Clause             | `apps/web-customer/public/rtl/`, licence beside it       |

The map credits `© OpenMapTiles © OpenStreetMap contributors` from the archive's own metadata (the
style and the PMTiles metadata both carry it). The archive and its source cache are NOT committed:
`data/maps/*` is ignored except `data/maps/fonts/`; a fresh checkout runs `pnpm maps:download` then
`pnpm maps:tiles`.

## Known gaps

- The Tifinagh range is generated but the committed Noto Naskh Arabic font has **zero** glyphs for it
  (the generator reports it). A place whose only name is Tifinagh would render incomplete; in the
  archive 28 of 29 labels at Sétif z13 have `name:ar`, which the style prefers (KNOWN-LIMITS KL-45).
- Tile freshness tracks the extract: `region.osm.pbf` is downloaded on demand, not on a schedule.
  The Phase 7 runbook owns refreshing it.

## Verification of this change

`pnpm verify:full` on 2026-12-08, after the pipeline and style were replaced:

```
Unit, across the workspace:
packages/api-client test:unit:       Tests  37 passed (37)
packages/shared test:unit:           Tests  176 passed (176)
apps/mobile-provider test:unit:      Tests  47 passed (47)
packages/dispatch test:unit:         Tests  94 passed (94)
packages/ui test:unit:               Tests  11 passed (11)
apps/web-admin test:unit:            Tests   4 passed (4)
apps/web-customer test:unit:         Tests  25 passed (25)
apps/worker test:unit:               Tests  40 passed (40)
apps/api test:unit:                  Tests  312 passed (312)

Integration: 12 suites, 85 tests against real PostgreSQL+PostGIS and Redis — passed.
compose-smoke: PASS — 24 passed, 0 failed.
Playwright: 21 passed, including the two new route-continuity tests (Arabic and French).

EXIT=0
```

The route test was also run against the OLD archive and failed (z12: 76/88 sampled points had a
road), so it asserts the defect rather than painting the new archive green.

The build itself is verified by `pnpm maps:tiles` (exit 0, 43 s, 57 MB) and
`pnpm maps:tiles:verify` (15 checks, including the same tile over HTTP range requests).
