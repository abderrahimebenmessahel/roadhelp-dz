# ADR-0011: MapLibre GL JS + PMTiles; never public OSM/OSRM in production

- **Status**: Accepted
- **Date**: 2026-11-09
- **Phase**: 0

## Context

Maps are the product's primary interface. Algeria's coverage in the default cloud map styles is
adequate for cities and poor for desert and mountain roads. Tile providers charge, and their usage
policies forbid heavy production use of their free tiers.

## Decision

- **MapLibre GL JS** for all maps (it is the maintained open-source continuation of Mapbox GL, with no
  proprietary token).
- **Vector tiles in PMTiles** generated from a Geofabrik Algeria OSM extract, served by our own
  static/tile endpoint or MinIO. Never the public OSM tile servers in production.
- **Self-hosted OSRM** for routing distance/ETA. Never the public OSRM demo server in production.
- **Nominatim** for reverse geocoding, behind the geocoding port; endpoints are env-configured and
  public instances are development-only.
- Tiles are cached per-region by the service worker so the app works on a weak connection.
- Manual pin fallback when GPS is unavailable or denied, because a stranded driver must be able to
  point at a place on the road.

## Consequences

- We own a map pipeline (download extract → build tiles → build OSRM graph), which is a real
  operational cost. It is scripted in `scripts/maps/` and documented in `compose/README.md`.
- Tile freshness depends on extract refresh; a refresh runbook exists in Phase 7.
- Offline map area is bounded by a region cache, not the whole country, for storage reasons.

## Revision 2026-12-08 — the tiles are built by Planetiler

The decision above is unchanged (MapLibre, PMTiles, self-hosted, never a public tile server). What
changed is HOW the PMTiles are produced, because the hand-written builder was producing a map whose
roads were fragments in a real browser while every test was green.

- **Generator**: Planetiler (Apache-2.0), run in Docker, pinned by image digest
  `ghcr.io/onthegomap/planetiler@sha256:7a3ca3…`, producing the **OpenMapTiles** schema. The style
  now reads standard layers (`transportation`, `place`, `water`, `waterway`).
- **Why the hand-written builder was replaced, with the measurements**: a road segment crossing a
  tile edge was projected to `[NaN, NaN]` at the outside vertex and dropped from both tiles it
  crossed; and the road vocabulary omitted the `*_link` ramp classes while the style named them. On
  the old archive, 63.6 % (z12) / 73.9 % (z13) of points sampled every 500 m along the real OSRM
  route Sétif → Bordj Bou Arreridj had a road within 4 tile pixels; on the Planetiler archive the
  objective e2e test measures ≥ 95 % at ±6 px in a browser with `queryRenderedFeatures`.
- **Cost**: no licence fee and no runtime service. The build downloads 48 MB of standard auxiliary
  data once (water polygons, lake centerlines, Natural Earth) into `data/maps/sources/`, then rebuilds
  in 43 s on this machine. Output: 57 MB, z0–z14, 13,355 tiles.
- **Licences**: OSM data ODbL; OpenMapTiles schema CC-BY 4.0; Natural Earth public domain; water
  polygons/lake centerlines ODbL; glyphs OFL 1.1. The map credits
  `© OpenMapTiles © OpenStreetMap contributors`, carried in the archive metadata and the style.
- **Operational note**: the archive and its source cache are generated artifacts and stay out of git
  (`data/maps/*` is ignored except the fonts). A fresh checkout runs `pnpm maps:download` then
  `pnpm maps:tiles`; full details, commands and measurements are in `docs/MAP-PIPELINE.md`.
