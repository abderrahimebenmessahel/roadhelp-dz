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
