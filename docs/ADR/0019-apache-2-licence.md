# ADR-0019: Apache-2.0 licence and public-repository release

- **Status**: Accepted — supersedes ADR-0014 (deferred licence and legal form)
- **Date**: 2026-12-27
- **Phase**: open-source readiness (not Phase 6)

## Context

ADR-0014 deliberately left the repository without a licence grant while the owner considered
copyleft versus permissive terms and a corporate partner. The owner has since decided to publish
the code as an open-source project under **Apache-2.0** while keeping legal questions (provider
licensing, competition law, liability) tracked separately in `docs/LEGAL-CHECKLIST.md`.

## Decision

1. The repository is licensed under **Apache License 2.0**. The copyright holder recorded in
   `LICENSE`, `NOTICE` and the package metadata is the owner from `git config user.name`
   (`rimob`, 2026).
2. `NOTICE` and `THIRD-PARTY-LICENSES.md` carry the required third-party attributions (OpenStreetMap
   under ODbL, Geofabrik, MapLibre, mapbox-gl-rtl-text, PMTiles and the Noto Naskh Arabic font under
   OFL 1.1). `pnpm license:scan` reproduces the dependency licence classification and must report
   zero incompatible/unknown licences.
3. Contributions are accepted under Apache-2.0 with a Developer Certificate of Origin sign-off
   (`CONTRIBUTING.md`).
4. The code being open source does **not** change the legal status of the service or provide a
   legal conclusion on provider authorisations, competition law or personal-data duties. Those stay
   in `docs/LEGAL-CHECKLIST.md`. The optional proposal-range configuration (ADR-0018) remains the
   lever for a later legal answer.
5. Publication follows the staged gate in the release runbook: a private GitHub repository first,
   CI green, a fresh-clone check and a clean history (no personal data, no EAS identifiers, no OSM
   extracts/artefacts), then public visibility.

## Consequences

- Third parties may use, modify and distribute the code under Apache-2.0, with attribution and the
  retained NOTICE/third-party notices.
- The owner remains the copyright holder and maintains the repository; no legal entity form is
  asserted by this ADR.
- `docs/LEGAL-CHECKLIST.md` L10 is resolved as Apache-2.0; the other legal questions stay open.
- Any future dependency that introduces a GPL/AGPL/LGPL or unknown licence will fail
  `pnpm license:scan` until replaced or explicitly cleared.
