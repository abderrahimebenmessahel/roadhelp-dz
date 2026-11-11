# Assumptions Register — RoadHelp DZ (نجدة الطريق)

- **Status**: Phase 0 register (living document)
- **Date**: 2026-11-09
- **Owner**: Founding engineering team
- **Purpose**: every guess the build depends on, written down so it can be corrected instead of
  silently becoming "the way things are".

**Rules.** One assumption per numbered entry. Each states the assumption, why it was made (the
evidence, or the _absence_ of evidence), the impact if it is wrong, and what would falsify it. A
falsified entry is struck through and superseded by a new numbered entry — never edited in place,
because the history is the point. Nothing here is a fact; legal questions live in
`docs/LEGAL-CHECKLIST.md`.

---

## A1. Working name and Arabic name

- **Assumed**: working name **RoadHelp DZ**; Arabic «نجدة الطريق» under consideration; the owner decides finally.
- **Why**: `AGENTS.md`/PRD use the working name and mark the Arabic name undecided; no trademark search exists.
- **Impact if wrong**: strings, translation keys, seeds, docs, domain and partner copy change; no code should depend on the name.
- **Falsified by**: the owner choosing another name, or a trademark conflict on either one.

## A2. Source licence deliberately deferred

- **Assumed**: a placeholder `LICENSE` with no grant; no licence asserted anywhere; the choice is the owner's, with counsel.
- **Why**: explicit owner instruction — a free/open-source licence would weaken the negotiating position with a partner.
- **Impact if wrong**: with no grant, outside contributors cannot merge code; copyleft would also constrain what a partner may do.
- **Falsified by**: a dated decision by the owner, which supersedes this entry.

## A3. Non-profit, no commission, therefore no payment rails in v1

- **Assumed**: a non-profit that takes **no commission**, so v1 has no rails beyond `CASH`; cards sit behind a flag and an adapter.
- **Why**: `AGENTS.md` §1 and PRD §7; whether the platform will ever hold funds is unresolved.
- **Impact if wrong**: a fee model changes pricing, dispatch fairness, provider earnings and the legal position (§8-§9).
- **Falsified by**: the owner introducing any commission, fee or fund-holding model.

## A4. Algeria only; Arabic primary, French secondary, Darija wording

- **Assumed**: Algeria-only deployment; **Arabic primary**, French secondary, wording close to Algerian Darija.
- **Why**: `AGENTS.md` §8 and PRD §4; the users are Algerian drivers on Algerian roads.
- **Impact if wrong**: another market means a new locale, emergency numbers, currency, map data and a data-protection re-check.
- **Falsified by**: a second launch country, or a partner demanding a French-first UI.

## A5. Customer app is a PWA

- **Assumed**: a React **PWA** with no app-store install, because a driver or family member opens a shared link.
- **Why**: PRD §2 and §7 (no native customer app in v1); the share-trip link is core to SOS and family alerts.
- **Impact if wrong**: native means store accounts, review cycles, build tooling and a second codebase; PWA background work is limited.
- **Falsified by**: a partner requiring a native app, or store distribution becoming a launch requirement.

## A6. Provider app is Expo React Native with background location

- **Assumed**: Expo React Native, reporting location in the background while online or on a job.
- **Why**: PRD §6.2 and ARCHITECTURE §1; providers accept jobs across a shift, so a closed app must stay reachable.
- **Impact if wrong**: if background location is unusable on target devices, dispatch degrades to foreground plus polling — more battery, worse ETAs.
- **Falsified by**: measured background-location failure on the A12 device, or an OS policy change.

## A7. Phone SMS OTP is the primary auth; email OTP is the fallback; no passwords

- **Assumed**: `+213` phone with an SMS one-time code; email OTP fallback; **no password stored anywhere**.
- **Why**: `AGENTS.md` §8 and ARCHITECTURE §3 (OTP login, rotating refresh tokens); users have phones, email is unreliable.
- **Impact if wrong**: if SMS fails, email becomes primary; a password flow adds a credential store, resets and a bigger legal surface.
- **Falsified by**: an SMS-provider evaluation showing poor Algerian delivery, or a cost model the owner rejects.

## A8. Cash is the default payment method

- **Assumed**: `CASH` is the only live method; card/mobile payment sits behind a disabled flag and an adapter.
- **Why**: PRD §5-§7 and `AGENTS.md` §5; Algerian towing is cash, and the platform never holds funds (A3).
- **Impact if wrong**: a rail needs a PSP contract and probably an authorisation (§8), and changes dispute and reconciliation flows.
- **Falsified by**: the owner opening a PSP account, or a partner requiring in-app payment.

## A9. Provider licensing is unresolved; verification records but never certifies

- **Assumed**: the provider's own licence and liability position is **unresolved**; verification stores documents and never asserts validity.
- **Why**: `docs/LEGAL-CHECKLIST.md` §2 is unanswered and blocking; the owner will consult a lawyer.
- **Impact if wrong**: an "intermediary or operator" answer adds required fields, insurance proof and launch gates the schema must be ready for.
- **Falsified by**: counsel's written answer — the only thing that can close it.

## A10. Partner integration is additive and read/request-scoped

- **Assumed**: a partner sends requests and receives events via scoped keys and signed webhooks, never replacing our dispatch, pricing or state machine.
- **Why**: PRD §6.5 and ARCHITECTURE §3 (`READ_ONLY` / `REQUEST_WRITE`, sandbox); the platform is the system of record.
- **Impact if wrong**: a partner expecting to own dispatch or pricing needs multi-tenancy and white-labelling — a different product.
- **Falsified by**: a signed contract with such requirements; "Yassir" is an example only (§7).

## A11. Geofabrik Algeria extract plus self-hosted OSRM

- **Assumed**: Algeria tiles from a **Geofabrik OSM extract** into PMTiles; distance/ETA from a **self-hosted OSRM** instance.
- **Why**: `AGENTS.md` rule 4: public tile servers and the OSRM demo server are development-only, at zero cost with no quotas.
- **Impact if wrong**: a stale extract or a failed OSRM build means dispatch compares distances on bad data; no commercial vendor is contracted.
- **Falsified by**: a measured extract and routing evaluation in the Phase 1 data step.

## A12. Mid-range Android, weak 3G, limited storage

- **Assumed**: the PWA must work on a mid-range Android over weak 3G with little storage, so tiles are vector and cached per region.
- **Why**: PRD §1 (weak-network path) and §6.1; the user is stranded on a rural road.
- **Impact if wrong**: better devices mean over-engineering; worse ones mean the tile budget and offline strategy need retuning.
- **Falsified by**: field testing on real devices, or pilot feedback reporting the opposite.

## A13. No Bangladesh-style device-fleet assumptions

- **Assumed**: nothing assumes a specific national device fleet, OS mix, Android fork, carrier or connectivity pattern; gates are capability-based.
- **Why**: the family's earlier field experience in Bangladesh is not evidence about Algerian users; no telemetry exists yet.
- **Impact if wrong**: an app tuned to one fleet breaks on the first unknown device.
- **Falsified by**: real device and network telemetry from the pilot, which does not exist yet.

## A14. Load-test target, not a forecast

- **Assumed**: a Phase 2 target of **200 concurrent providers and 500 concurrent requests on one developer machine**.
- **Why**: a harness needs a defined number, and one machine is what we have at zero cost.
- **Impact if wrong**: it is a **test target, not a forecast and not a verified result** — passing it says nothing about capacity.
- **Falsified by**: a recorded load run pasted into the phase report (`AGENTS.md` rule 1).

## A15. Free tier means zero cost at demo scale

- **Assumed**: the `docker compose up` stack runs at **zero ongoing cost** at demo and pilot scale.
- **Why**: `AGENTS.md` rule 3; the goal is a one-region pilot, not national scale.
- **Impact if wrong**: real scale needs a VPS, domain, backups and monitoring, so cost per request is not zero.
- **Falsified by**: an infrastructure cost estimate for the pilot's actual traffic.

## A16. Third-party API existence is unverified

- **Assumed**: any claim that a third-party API exists (for example **BaridiMob**) is **unverified** until the owner confirms it.
- **Why**: no account, documentation or credentials exist for any Algerian mobile-payment API; no partner has been contacted.
- **Impact if wrong**: a deck or investor claim built on it would be false, and code against it fails at integration time.
- **Falsified by**: the owner confirming the API and handing over credentials for a spike.

## A17. Name, logo and brand rights are unverified; partners are examples

- **Assumed**: the trademark status of the name, the logo and any referenced brand (**Yassir** is an example only) is **unverified**.
- **Why**: no trademark search, no brand guidelines and no partner agreement exist (checklist §7).
- **Impact if wrong**: a name conflict or unauthorised brand use is a legal problem and a public embarrassment.
- **Falsified by**: a trademark search result and/or a signed partner agreement.

## A18. Toolchain: pnpm on Node 22 LTS, pinned in-repo

- **Assumed**: pnpm workspaces on a Node LTS line (assumed Node 22), pinned via `packageManager` and `.nvmrc` with an engines check.
- **Why**: `AGENTS.md` §4 documents pnpm commands; the repo currently has **no `package.json`**, so nothing is chosen or tested.
- **Impact if wrong**: an unpinned toolchain gives "works on my machine" drift; non-LTS Node adds quarterly churn for a small team.
- **Falsified by**: the first `pnpm install` failing, or a dependency needing another Node major.

## A19. CI runs on GitHub Actions

- **Assumed**: GitHub Actions runs `verify:quick` on pull requests and `verify:full` on the main branch.
- **Why**: ARCHITECTURE §10 lists it and the planned `.github/` layout assumes it; no remote exists yet.
- **Impact if wrong**: moving hosts rewrites the pipeline and re-creates status checks; the `verify:*` scripts are host-independent.
- **Falsified by**: the owner creating the remote elsewhere, or the load tests needing self-hosted runners.

## A20. One Algerian timezone, no DST; timestamps stored UTC

- **Assumed**: a single timezone (`Africa/Algiers`, UTC+1) with **no DST shift** in the app's lifetime; storage is UTC, rendering is local.
- **Why**: standard practice, and years of stable Algerian DST policy; the codebase avoids local-time storage.
- **Impact if wrong**: a DST change breaks offer timeouts, night surcharges and ETA windows; all local arithmetic must use the tz database.
- **Falsified by**: an official change to Algerian time rules, or a deployment outside Algeria.

## A21. Rural geocoding assumed poor; the map pin is authoritative

- **Assumed**: geocoding of rural Algerian addresses is **unreliable**; the tapped pin is authoritative, behind an adapter port.
- **Why**: no Algerian geocoding provider has been evaluated; OSM address coverage in rural Algeria is thin.
- **Impact if wrong**: better coverage loses a convenience; worse means address entry is search-aided and dispatch never trusts an address string.
- **Falsified by**: an adapter evaluation with a measured hit rate on real addresses.

## A22. Three provider classes plus fuel delivery — a guess

- **Assumed**: providers split into **tow truck**, **vulcanisateur** and **mobile mechanic**; **fuel delivery** is a service, not a class.
- **Why**: PRD §6.1-§6.2 lists exactly these; it is a product guess, not a legal one.
- **Impact if wrong**: different licence classes (checklist §2) change the class-to-authorisation mapping, dispatch eligibility and per-class pricing.
- **Falsified by**: counsel's answer on licence classes, or a pilot revealing a fourth class.

## A23. "Unknown problem type" is an explicit fallback

- **Assumed**: unmatched symptoms produce an explicit **unknown** outcome: dispatch general help, flag admin triage, no AI guess.
- **Why**: PRD §6.7 (rule tree, no paid AI); guessing a service sends the wrong vehicle, which is worse than a delay.
- **Impact if wrong**: if unknown dominates, dispatch quality depends on triage capacity, so the rules and the triage queue need work, not a model.
- **Falsified by**: the pilot's measured distribution of problem types.

## A24. Emergency numbers are config and are unverified

- **Assumed**: the list (Protection Civile 14, Gendarmerie 1055, Police 17, SAMU 14) is **unverified**; it must be config, not a UI string.
- **Why**: `AGENTS.md` §6 lists them, but no official source has been checked (checklist §6).
- **Impact if wrong**: a wrong number in an emergency flow is the worst bug in the product, and the copy must not imply we replace 14/1055.
- **Falsified by**: confirmation from the services themselves or from counsel.

## A25. Demo and pilot data is synthetic only

- **Assumed**: until consent, retention and export exist, all demo and load-test data is **synthetic**, never real personal data.
- **Why**: Law 18-07 duties are unimplemented (checklist §4); `pnpm simulate` exists so no real data is needed.
- **Impact if wrong**: real personal data before consent and retention creates duties we cannot honour and contaminates the partner demo.
- **Falsified by**: nothing technical — only the legal machinery landing, which is a phase gate.

---

## Assumptions I deliberately did NOT make

These belong to the owner. The register records the absence of an answer on purpose.

- **Pricing levels.** The tariff _formula_ is designed (base + per-km + vehicle class + surcharges + a cap); no fare value is asserted.
- ~~**Launch region.** No wilaya, city or pilot territory is chosen.~~ **RESOLVED 2026-11-10 by the owner**: Sétif and Bordj Bou Arreridj wilayas plus the A1 segment between them, with a safety margin. It is _configuration_ (`packages/shared/src/region.ts`), not hard-coded: schema, APIs and architecture stay country-wide; only the seed data, the simulator, the map bounding box and the demo data are bounded.
- **Whether to contact Yassir.** No partner has been contacted and none appears in product copy; that conversation is the owner's call.
- **Branding and identity.** No palette, logo, domain or tagline is chosen; the design system is token-driven.
- **Legal form and the licence question.** The entity form and the towing-licence answer are counsel's, not engineering's. **The owner's Phase 1 decision**: assume the platform is an information/matching intermediary only — not a transport operator, no payment handling, no commission. No code draws a legal conclusion; provider documents are _configurable data_ so a lawyer's answer changes configuration, not code.
- **Public launch timing.** No launch date, region count or marketing commitment is assumed anywhere in this repository.

## Phase 1 additions

- **A26 — Launch region as configuration.** Sétif (19) and Bordj Bou Arreridj (34) + the A1 corridor, 25 km margin. Owner-decided 2026-11-10. If wrong, `DEFAULT_LAUNCH_REGION` in `packages/shared/src/region.ts` is the single edit; the seed, simulator and tests derive from it.
- **A27 — The platform is an information/matching intermediary.** Owner-decided 2026-11-10. If wrong, the consequences are legal (licensing, liability, insurance fields) and land in `docs/LEGAL-CHECKLIST.md`, not in code paths.
- **A28 — Document types are data, not enums.** `document_requirements.document_type` is a text column with a format CHECK so an admin can add one without a migration. Falsified if counsel requires a fixed statutory list.
- **A29 — Verification runs on the owner's shell, not the engineering shell.** A gate that exits 0 in one shell and not the other is a defect in the gate, not a difference of opinion. The Phase 1 report's `verify:full` claim is now scoped to "from PowerShell on the owner's machine", and the smoke step no longer depends on `bash` or on a single docker probe. If this assumption is wrong — i.e. a shell-specific gate failure is acceptable — the Phase 1 report's section 9 should be rewritten to record that instead.

## Phase 2 additions

- **A30 — RESOLVED 2026-11-11: the launch region's box is derived from REAL administrative boundaries.**
  `scripts/maps/wilaya-boxes.sh` reads the Geofabrik extract for the relations tagged
  `ISO3166-2=DZ-19` / `DZ-34` (the actual wilaya polygons) and for the `highway=motorway` ways
  carrying `ref=A1`, and `packages/shared/src/region.ts` carries the result as configuration
  (`areas` plus the corridor's `bounds`). `regionBoundingBox` unions them and applies the margin
  once, and reports its provenance so a caller can tell real geometry from an approximation.
  *If wrong* (the derivation is re-run and produces different numbers): re-run the script with
  `--write`, update `DEFAULT_LAUNCH_REGION.areas`, and re-run `pnpm maps:download && pnpm maps:osrm`
  — the extract, the graph, the simulator and the tests all read the one function.
- **A31 — The `provider_not_verified` error code is engineering's, not the API design's.**
  `docs/API-DESIGN.md` §2 names a `provider_not_verified` gate but no error code existed for it, so one
  was added to `packages/shared`'s `ERROR_CODES` and mapped to 403 in the problem-details filter.
  *If wrong*: the code is removed and the route answers `forbidden`, which loses the client's ability to
  tell "not signed in" from "not verified".
- **A32 — The dispatch profile's providers are re-seeded per run, not persisted.**
  The 200 providers and 500 requests of the acceptance profile are inserted into a Testcontainers
  database by the test itself and dropped with the container. A run against the *seeded* development
  database is not what this phase proves. *If wrong*: the profile is re-pointed at `pnpm db:seed` data
  and its numbers change.
- **A33 — The simulator publishes positions at three decimals, matching the API's idle precision.**
  The simulator used to coarsen to two decimals (~1.1 km) against a comment citing a retention rule
  `docs/DATA-MODEL.md` does not state, while `apps/api/src/realtime/position.ingest.ts` stores three
  decimals (~110 m) for an idle provider. The simulator now mirrors the platform.
  *If wrong*: the platform's rule is the single source, and the simulator follows it; if the platform
  changes, both change together.

## Phase 1 additions

- **A26 — Launch region as configuration.** Sétif (19) and Bordj Bou Arreridj (34) + the A1 corridor, 25 km margin. Owner-decided 2026-11-10. If wrong, `DEFAULT_LAUNCH_REGION` in `packages/shared/src/region.ts` is the single edit; the seed, simulator and tests derive from it.
- **A27 — The platform is an information/matching intermediary.** Owner-decided 2026-11-10. If wrong, the consequences are legal (licensing, liability, insurance fields) and land in `docs/LEGAL-CHECKLIST.md`, not in code paths.
- **A28 — Document types are data, not enums.** `document_requirements.document_type` is a text column with a format CHECK so an admin can add one without a migration. Falsified if counsel requires a fixed statutory list.
- **A29 — Verification runs on the owner's shell, not the engineering shell.** A gate that exits 0 in one shell and not the other is a defect in the gate, not a difference of opinion. The Phase 1 report's `verify:full` claim is now scoped to "from PowerShell on the owner's machine", and the smoke step no longer depends on `bash` or on a single docker probe. If this assumption is wrong — i.e. a shell-specific gate failure is acceptable — the Phase 1 report's section 9 should be rewritten to record that instead.

## Phase 2 additions

- **A30 — The launch region's bounding box is derived from wilaya centres, not from boundaries.**
  `regionBoundingBox` expands each wilaya's _approximate centre_ by `marginKm`. Algeria's wilaya
  boundaries are not present as geometry in this repository (an extract of them is possible but was
  not landed this phase), so the box covers the two wilaya centres plus 25 km — which is narrower than
  either wilaya and narrower than the A1 corridor between them. Owner-decided 2026-11-10, and the
  review of Phase 2 flagged it.
  _If wrong_: the pilot's map extract, the OSRM graph and the simulator all stop short of a fault
  reported on a wilaya edge. _Closes when_: real wilaya boundary geometry is derived (the Geofabrik
  extract already contains the relations) and `regionBoundingBox` reads it, or the owner names a
  wider explicit box. Everything downstream reads the one function, so this is a single edit.
- **A31 — The `provider_not_verified` error code is engineering's, not the API design's.**
  `docs/API-DESIGN.md` §2 names a `provider_not_verified` gate but no error code existed for it, so one
  was added to `packages/shared`'s `ERROR_CODES` and mapped to 403 in the problem-details filter.
  _If wrong_: the code is removed and the route answers `forbidden`, which loses the client's ability to
  tell "not signed in" from "not verified".
- **A32 — The dispatch profile's providers are re-seeded per run, not persisted.**
  The 200 providers and 500 requests of the acceptance profile are inserted into a Testcontainers
  database by the test itself and dropped with the container. A run against the _seeded_ development
  database is not what this phase proves. _If wrong_: the profile is re-pointed at `pnpm db:seed` data
  and its numbers change.
