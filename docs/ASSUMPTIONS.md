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

- **A30 — SUPERSEDED BY A34 (2026-11-14).** The original entry assumed the launch region's bounding
  box was derived from wilaya _centres_, which is narrower than either wilaya and narrower than the
  A1 corridor between them. It was closed in A34, which records the boundary-derived box, the
  rebuilt extract and graph, and the re-verified Sétif → Bordj Bou Arreridj route.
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
- **A33 — The simulator publishes positions at three decimals, matching the API's idle precision.**
  The simulator used to coarsen to two decimals (~1.1 km) against a comment citing a retention rule
  `docs/DATA-MODEL.md` does not state, while `apps/api/src/realtime/position.ingest.ts` stores three
  decimals (~110 m) for an idle provider. The simulator now mirrors the platform.
  _If wrong_: the platform's rule is the single source, and the simulator follows it; if the platform
  changes, both change together.

## Phase 3 additions

- **A34 — CLOSED: the launch region's bounding box comes from REAL administrative boundaries.**
  `scripts/maps/wilaya-boxes.sh` reads the Geofabrik extract for the relations tagged
  `ISO3166-2=DZ-19` / `DZ-34` (the actual wilaya polygons) and for the `highway=motorway` ways
  carrying `ref=A1`, and `packages/shared/src/region.ts` carries the result as configuration
  (`areas` plus the corridor's `bounds`). `regionBoundingBox` unions them and applies the 25 km
  margin once, and reports its provenance so a caller can tell real geometry from an approximation.
  The clipped extract and the OSRM graph were rebuilt from that box, and the Sétif → Bordj Bou
  Arreridj route was re-verified over the real graph (see `docs/PHASE-REPORTS/phase-3.md` §2).
  _If wrong_ (the derivation is re-run and produces different numbers): re-run the script with
  `--write`, update `DEFAULT_LAUNCH_REGION.areas`, and re-run `pnpm maps:download && pnpm maps:osrm`
  — the extract, the graph, the simulator and the tests all read the one function.
- **A35 — The customer PWA keeps its own HTTP client; `@roadhelp/api-client` is the contract gate.**
  AGENTS.md §5 names `api-client` as the client every app imports, but the PWA's client carries
  three things the shared package has no reason to know: the offline queue's persisted idempotency
  key, the service-worker-friendly same-origin base URL, and the browser's raw `ApiError` shape.
  The two are kept honest the other way: `packages/api-client` grows one method per shipped
  endpoint and `openapi-parity.spec.ts` fails if the committed spec and the client disagree in
  EITHER direction, so the PWA cannot drift away from the contract it is not importing.
  _If wrong_: the PWA switches to the shared client and its queue/key handling moves there, which is
  a refactor of one file plus the parity table.
- **A36 — The emergency list renders one row per configured entry, so the digits 14 appear twice.**
  Algeria routes Protection Civile and SAMU to the same number, and AGENTS.md §6 lists both. The PWA
  therefore shows two rows for `tel:14` with different labels, and the e2e test counts per tel URL
  rather than asserting one row each. _If wrong_: the operator removes one entry from
  `EMERGENCY_NUMBERS`, and the list and the test follow the configuration with no code change.
- **A37 — The public spec deliberately omits the admin routes and `PATCH /providers/me/availability`.**
  `openapi.yaml` is the PARTNER-facing contract (its own scope note, docs/SECURITY.md §3): the admin
  moderation routes and the provider availability toggle are not published. Phase 3 added the twelve
  routes and left those out, so a partner building against the spec cannot discover an unauthenticated
  admin surface from it. _If wrong_: a partner needs one of them, and it is added with its own
  review — not by publishing the whole admin surface.

## Phase 4 additions

- **A38 — The map's tiles are served from the app's own origin, not the tileserver's.** A PMTiles read
  is a `fetch`, so it falls under CSP `connect-src`: while the archive lived on `127.0.0.1:8081`, that
  origin had to be named in the policy in every deployment, and a map that broke in an environment
  whose address nobody anticipated was the result. The app's nginx now proxies `/tiles/` to the
  `tileserver` service, so a relative URL is enough and the policy stays `'self'` plus the API. The
  archive itself stays on the tileserver's bind mount, so rebuilding the tiles does not rebuild the
  app. _If wrong_: a deployment serves the archive from a CDN, which needs that origin in
  `connect-src` and is then a stated exception rather than a default.
- **A39 — The glyph pipeline runs in a container because fontnik has no Windows prebuild.**
  `pnpm maps:glyphs` generates the map's SDF glyph ranges with `fontnik` (the tool map renderers
  use), and fontnik ships native prebuilds for darwin and linux only. This repository is developed
  on Windows, so the generator runs in `node:22-bookworm` — Debian/glibc, because fontnik's linux
  prebuild will not load on Alpine's musl. The npm install happens in its OWN directory inside the
  container: `npm i fontnik` with the repository mounted added `"fontnik": "^0.7.7"` to the ROOT
  package.json and wrote a package-lock.json, which then invalidated the Docker deps layer and
  broke every later image build. _If wrong_: a Windows prebuild of fontnik appears, or a
  pure-JavaScript glyph generator is adopted, and the Docker requirement disappears.
- **A40 — The built app is bind-mounted into the `web-customer` container, like the api's dist.** On
  this machine the image build cannot reinstall its dependencies: BuildKit's build network gets
  `connect ETIMEDOUT` from the npm registry while a plain `docker run` reaches it, so a failed build
  leaves the PREVIOUS image in place and the container silently serves a stale bundle — which is how
  the map's place labels went missing on 2026-11-16 with every test green. The image still carries the
  whole build for anybody running it without the source tree; the mount is the development answer,
  and it is the same pattern the api container has always used. _If wrong_: the build network is
  fixed, or the app moves to a single static host, and the mount can be dropped.
- **A41 — One font covers both scripts the place names need, and Noto Sans was removed for having no
  Arabic.** Noto Naskh Arabic has 181 glyphs in 0-255 (the Latin names OSM carries as French
  spellings) and 256 in the Arabic block, while Noto Sans' Arabic range is 32 bytes with zero
  glyphs — and a two-font stack would need the two ranges merged per fontstack, an extra step for a
  script set one file already covers. The generator prints the coverage table on every run, so this
  is a measurement rather than a hope. _If wrong_: a place name appears as boxes, and the coverage
  table names the range to add; the second font is a generator edit, not a redesign.
- **A42 — `CUSTOMER_APP_URL` is the address a share link must resolve at, and it defaults to the
  dev server.** The minted link used to be `API_PUBLIC_URL + /trips/{token}/live`, which opened JSON
  in a browser; it is now `CUSTOMER_APP_URL + /trips/{token}`, and the PWA reads the token from its
  own path. The variable is required-with-a-default (`http://localhost:5173`) rather than required
  without one, so an existing `.env` keeps booting; a deployment must set it to the app's real
  origin. _If wrong_: a production deployment ships links pointing at localhost, which the share
  button's own SMS makes visible immediately.
- **A43 — The provider app's token pair lives in the DEVICE KEYSTORE, and a locked keystore costs a
  cold start, not a session.** `expo-secure-store` persists the pair (access + rotating refresh) in
  iOS's Keychain / Android's Keystore; the app keeps the access token in memory as well, so a
  keystore that refuses a write only loses the session at the NEXT launch. This is the opposite
  trade-off from the PWA, deliberately: a phone has a hardware-backed store a browser does not.
  _If wrong_: a provider is signed out after a restart, and the fix is a Keychain accessibility
  option, not a different scheme.
- **A44 — Everything with a decision in the provider app lives outside its components.** The offer
  deadline, the next job step, the tracking policy, the month arithmetic, the navigation URLs and
  the keystore use are plain TypeScript in `src/api/*`, tested with vitest in node; the screens only
  render. That is why 48 Node tests exist alongside the root render test (KL-42) — the separation is
  a deliberate answer to "no device here", not an accident.
- **A45 — `LOADING` is part of the provider's job-status vocabulary because the state machine has
  it.** Migration 007's `request_transitions` carries ARRIVED → LOADING and LOADING → DONE, and a tow
  truck needs a word for "the car is aboard"; the HTTP route's enum had omitted it. Adding it to the
  route (and to the api-client type and the openapi schema) makes the route's vocabulary match the
  machine it claims to mirror. _If wrong_: a client sends LOADING and the database's trigger refuses
  the UPDATE — the failure is loud, which is the design.
- **A46 — The provider app's default API address is `http://10.0.2.2:4000/v1`, the Android
  emulator's alias for the host's localhost.** It is overridable with `EXPO_PUBLIC_API_URL` and it
  is UNTESTED on a device (KL-41): no emulator or phone exists here, so the default is reasoned from
  the emulator's documented network layout rather than observed.

- **A47 — `MODERATOR` is a staff role with a narrower mandate than `ADMIN`.** Read the dashboard,
  review submitted documents, moderate the directory, open and resolve disputes; not verify, suspend,
  ban, create tariffs or configure requirements. The API enforces it (guard + service) and the UI does
  not render controls the role cannot use (docs/SECURITY.md §3).
- **A48 — A suspension cancels OPEN offers but leaves a HELD job in place.** The customer is already
  mid-service with that provider; cancelling the job would strand them at the roadside. Dispatch
  excludes the provider from every NEW round because its candidate query requires `VERIFIED`.
- **A49 — The admin live map uses the platform's idle precision (three decimals, ~110 m).** An
  operator runs a board; the exact pickup is in the request row and is not needed to see where the
  fleet is. A screenshot of the dashboard is therefore no more precise than a customer's map.
- **A50 — The admin e2e creates a `MODERATOR` account and its fixtures with plain SQL.** The
  verification queue, an open offer and a finished dispute are STATES no customer/provider route can
  produce on demand, and the actions under test are the admin ones that change them. The suite drives
  the real OTP UI for authentication; only the starting state is seeded.
- **A51 — The Android test route is an EAS development build, not Expo Go.** Expo Go in Play Store is
  SDK 58 and this app is SDK 52, and Expo's own documentation states that `TaskManager` / foreground
  and background services are not available in Expo Go on Android. A development APK is the only route
  that can really test background location. The SDK was NOT upgraded: it would be a large, risky
  migration and still would not enable background services in Expo Go. Evidence and quotes are in
  `docs/DEVICE-ACCEPTANCE.md` §0.
- **A52 — `device:scenario` is a fixture, not a product rule.** It takes other seeded providers
  offline and re-centres the chosen provider's ~2 km coverage polygon on the coordinates passed, so a
  request from the owner's actual location can reach the phone. `device:cleanup` restores the previous
  online flags and the original polygon from `apps/mobile-provider/.device-scenario.json`.
- **A53 — LAN exposure is an override file, never the default stack.** `compose/docker-compose.lan.yml`
  replaces the API's `127.0.0.1` binding with a LAN binding, and only for the duration of the test;
  the base compose file is untouched. The Windows firewall rule is printed as a copy-paste elevated
  command, never applied silently. Cleartext HTTP is enabled only in the `development` EAS profile.
- **A54 — `pnpm device:otp` requests a fresh code before reading it.** The API stores OTPs hashed and
  a code is single-use, so merely reading the last logged line can print an expired or consumed code.
  The script calls the real OTP request endpoint, then reads the console adapter's line; the console
  adapter remains development-only and is refused in production by its own guard.
- **A55 — The Expo 52 build keeps pnpm's isolated linker and pins the autolinking import in the
  app's own `react-native.config.js`.** From `android/`, Gradle's bare `node --eval` autolinking
  cannot load Expo's own `react-native.config.js` through the pnpm symlink, so it falls back to
  `namespace "expo.core"` in `build.gradle` and generates an import for a class that does not exist.
  Expo's monorepo guide says isolated installs are supported from SDK 54, and for SDK 53 and earlier
  recommends `nodeLinker: hoisted`; switching this repo would change every workspace's install and
  image layout. The failure here is one config load, so the project-level override supplies the exact
  import Expo's config would have, and `pnpm device:doctor` runs Gradle's exact command from a
  temporary prebuild and fails unless it resolves `expo.modules.ExpoModulesPackage` to a real class.
  _If wrong_: the override is SDK-version-specific, so an SDK upgrade must revisit it (the doctor
  fails loudly); if another isolated-layout native failure appears, the documented fallback is
  `nodeLinker: hoisted` with an ADR and a full gate.
- **A56 — EAS builds this repo with pnpm 9.15.5 and `--no-frozen-lockfile`, while the local doctor
  uses pnpm 12.** The cloud log shows "Lockfile is up to date, resolution step is skipped", so the
  committed resolution is honored; the autolinking failure is about the symlink LAYOUT, not pnpm's
  version, and the doctor reproduces it with the exact Gradle command. _If wrong_: a future pnpm 9
  install could resolve peers differently; the next EAS build is the proof, and the doctor is the
  early warning.
- **A57 — `device:build` runs `pnpm dlx --ignore-scripts`.** The first local `eas-cli` install asked
  for approval of `dtrace-provider`/`protobufjs` build scripts. `dtrace-provider` is an optional
  native binding pulled only by EAS CLI's temporary dlx cache and is not needed; disabling scripts
  makes that first-run prompt a non-issue. The repository's own install has no unapproved scripts
  (`pnpm install --frozen-lockfile` passes).
- **A58 — The first-launch red screen was a JavaScript-only export mismatch.** `App.tsx` exports
  `export function App`; `index.js` imported a default, so `registerRootComponent` received
  `undefined` and Expo's `withDevTools` read `displayName` on it. The fix is the named import. No
  native dependency, config plugin or APK change is involved; a Metro reload is sufficient. A bundle
  that builds (or exports) does not prove the component is defined; that is why the entry test exists.
- **A59 — Rendered-screen tests use Jest with React Native's preset; logic tests stay on vitest.**
  React Native's Flow JSX cannot be parsed by vitest's esbuild, so `App.render.spec.tsx` runs under
  `preset: "react-native"` with a pnpm-aware `transformIgnorePatterns` and a `.js` → source map for
  the workspace's NodeNext imports. `test:unit` runs vitest then Jest, so `verify:full` executes the
  root render test. Only native modules are mocked; App, screens, i18n and session state are real.
- **A60 — The entry test mocks `react-native` but not `App`.** It imports the REAL `src/App` through
  a tiny host-component mock so Node can load it, then asserts the value handed to
  `registerRootComponent`. A removed/renamed App export therefore fails the test, while the render
  test separately proves the real React Native renderer can mount the same component.
- **A61 — A headless execution of the Metro/Hermes bundle is not added.** The production export is
  Hermes bytecode (or a Metro graph that expects React Native's native globals), so Node cannot
  evaluate it without reimplementing the RN runtime; a partial mock would fail on the first native
  call and prove nothing about the entry. The two tests cover the actual failure class at the two
  seams available off-device: the entry module with native imports mocked, and the root component under the
  real React Native renderer. A phone remains the only full-runtime check (KL-41).
- **A62 — Emulator mode reaches the PC at `10.0.2.2`, and it does not use the LAN override.** The
  Android emulator's NAT maps `10.0.2.2` to the host's loopback interface, so `pnpm device:prepare
-Emulator` points the app at `http://10.0.2.2:4000/v1` and `http://10.0.2.2:8083/region` and leaves
  the base compose bindings (`127.0.0.1`) alone. Metro runs on `127.0.0.1:8082`; the script asks
  `adb reverse tcp:8082 tcp:8082` so the development client can open `exp://127.0.0.1:8082` from
  inside the emulator, and `10.0.2.2:8082` is the fallback when `adb` is unavailable. _If wrong_: the
  API is unreachable from the emulator and the app shows its offline state; the phone route (LAN
  override) is unaffected.
- **A63 — MapLibre Native needs Z/X/Y tiles, so the same PMTiles archive is also served by a
  go-pmtiles proxy.** The PWA reads `region.pmtiles` directly through MapLibre GL JS's `pmtiles://`
  protocol, which MapLibre Native does not implement. The `tiles-xyz` compose service (pinned
  digest, maps profile) answers `/region/{z}/{x}/{y}.mvt` from the same file over range requests;
  it contacts no public tile server. _If wrong_: the map shows an empty background while every other
  screen works; the archive is unchanged and the PWA path is independent.
- **A64 — The development APK is universal and includes `x86_64`.** `expo prebuild` generates
  `reactNativeArchitectures=armeabi-v7a,arm64-v8a,x86,x86_64` (observed in a temporary prebuild on
  2026-12-10), and neither `app.config.js` nor `eas.json` sets `buildArchs`, so the development
  profile's APK runs on an x86_64 emulator. A future `expo-build-properties` restriction must keep
  `x86_64` or the emulator route breaks. If wrong: `adb install` refuses the APK with
  `INSTALL_FAILED_NO_MATCHING_ABIS`; the build profile then needs `android.buildArchs` including
  `x86_64`.
- **A65 — The device scenario signs in with a MINTED refresh token, not a fresh OTP.** The OTP limit
  (3 requests / 15 minutes per number) is correct and is not weakened; a second scenario run inside
  the window cannot get a code, and the "latest logged code" is the previous, consumed one — the
  exact 400 that started this. `apps/api/src/dev/mint-session.ts` writes the same refresh-token row a
  real login writes, refuses `NODE_ENV=production`, is not an HTTP route, and is run ONLY as
  `docker exec roadhelp-api node apps/api/dist/dev/mint-session.js <phone>`. The plaintext token is
  cached in the gitignored `apps/mobile-provider/.device-session.json` and rotated through the real
  `/auth/refresh` on every run. If wrong: the token is still a live credential on a local dev stack;
  deleting the file and rerunning mints a new one, and `device:cleanup` does not need to revoke it
  (the family dies with the next expired token).
- **A66 — The scenario's pickup is ~3 km of ROAD distance from the provider, measured by OSRM.** The
  provider stays where the phone is; the pickup is a point north-east whose straight-line distance is
  corrected by real `/route` answers until the road distance is within ~100 m of `--offset-km`
  (default 3, `0` allowed for the old identical-point case). OSRM is the self-hosted container, never
  the public demo server (AGENTS.md §4). If wrong: the offer shows a different distance than the
  printed one — a routing/coordinate-order bug, visible in the one line the script prints.
- **A67 — `openNavigation` never calls `canOpenURL`, and the fallback is `geo:`.** On Android 11+
  package visibility makes `canOpenURL("google.navigation:…")` answer false on a phone that HAS Google
  Maps, which is exactly why the button was dead. The https directions link (`api=1`, `travelmode=driving`)
  needs no `<queries>` entry; `geo:` is the second attempt; both failing returns "failed" and the
  screens show a visible message. If wrong: the https link opens a browser instead of the Maps app on
  a device that has both — still a working hand-off, and the coordinates are visible on screen.
- **A68 — The redesign's native batch is exactly the modules the redesigned app uses.** MapLibre Native
  10.4.2 (the v10 line: its peers are RN >= 0.59.9 and Expo config-plugins >= 7, which SDK 52
  satisfies), `expo-haptics` 14.0.1, `expo-audio` 0.3.5 (SDK 52's supported player; `expo-av` is
  deprecated upstream), `expo-keep-awake` 14.0.3, `react-native-safe-area-context` 4.12.0,
  `@react-native-community/netinfo` 11.4.1, `react-native-svg` 15.8.0 and `@expo/vector-icons`
  14.0.4 — every version from SDK 52's own `bundledNativeModules.json`, not from memory. The batch is
  one build: adding any of these later would cost another cloud build. If wrong: `expo install
--check` and `pnpm device:doctor` fail before an EAS build is spent, and the doctor already passed.
- **A69 — The customer's phone number is revealed by ONE new route, to the holding provider only.**
  `GET /v1/providers/me/jobs/{requestId}/customer-contact` uses the same proof as the status route:
  an ACCEPTED offer held by the caller on a request in a `PROVIDER_HELD_STATUSES` status. The app
  reads it at press time and never caches it. The read is logged through the API's logger with the
  request and provider ids (not the number); a persisted `audit_log` entry needs a new event type and
  is recorded as a KNOWN-LIMIT. If wrong: the 403 path is unit-tested, and the query is the same join
  the integration-tested status route uses.
- **A70 — The in-app line from provider to pickup is a CONNECTOR, not a road route.** The API's
  `RouteResult` carries distance and duration but no geometry (dispatch asks OSRM with
  `overview=false`), so the map draws a dashed straight line and the turn-by-turn route stays the
  navigation hand-off's job. Drawing a fabricated polyline as if it were a road would be a lie; the
  limitation is in `docs/KNOWN-LIMITS.md`. If wrong: the line is visibly dashed and labelled by the
  screen's copy, and no distance is computed from it.
- **A71 — MapLibre Native reads Z/X/Y tiles, so `tiles-xyz` serves the SAME archive through a
  go-pmtiles proxy; glyphs come from the existing nginx tile server.** Both endpoints are written by
  `pnpm device:prepare` into `.env.local` (`EXPO_PUBLIC_TILES_URL`, `EXPO_PUBLIC_GLYPHS_URL`) for LAN
  (port 8083/8081 on the PC's IPv4) or emulator (`10.0.2.2`). Without them the app shows an honest
  "map needs local tiles" card and never contacts a public server. If wrong: the map is empty while
  every other screen works; the PWA's PMTiles path is independent.
- **A72 — A repeat accept from the provider who already holds the job is an idempotent SUCCESS, not
  a lost race.** The guarded UPDATE cannot match an offer that is no longer `OFFERED`, so the engine
  now reads that offer's own status under the request lock: if it is `ACCEPTED` and the request is in
  a `PROVIDER_HELD_STATUSES` status, the attempt returns `won: true, idempotent: true` without a
  second transition. A different provider's attempt is still the 409 — the invariant "two providers
  never accept one job" is unchanged and the integration suite asserts one ACCEPTED offer and one
  history row. The client also resolves a 409 by reading the request: that route is holder-only, so a
  readable held request is the same job, while a refused read is a real loss. _If wrong_: a
  double-tapping provider could be told they lost a job they hold — the phone bug this change exists
  for — and the integration test names it.
- **A73 — A failure is a named category, never silence.** `api/failure.ts` classifies network (no
  HTTP status), expired/refused (409 problem codes), unauthorized (401), server (5xx) and unknown;
  the screen renders the matching Arabic/French sentence and the caller logs `{kind, code, status}`.
  The accept sheet keeps the offer on a network failure (retryable) and removes it only when the
  server says the offer is gone. _If wrong_: the wording is a catalog edit, not a flow change.
- **A74 — The app records the last 30 API calls in development only.** The recorder wraps the
  `fetchImpl` passed to the API client, so every authenticated call is covered; it stores method,
  path (query stripped), status, RFC 7807 code and duration — never a header, token, body or phone
  number. The screen lives in Account and exists only when `__DEV__` is true. _If wrong_: a
  production build would show a diagnostics row and collect records; the guard is `__DEV__` in both
  the recorder and the Account row.
- **A75 — One formatter for money, distance and ETA, with locale units.** Arabic: `2 184 دج`,
  `3,1 كم`, `4 د`; French: `2 184 DA`, `3,1 km`, `4 min`. Latin digits, comma decimals, a plain space
  between thousands and a non-breaking space before the unit; prices are whole dinars (a frozen
  snapshot in centimes, rounded for display). `Intl.NumberFormat("fr-DZ")` produced `2.184,3` and is
  gone. _If wrong_: the checklist is in `api/format.test.ts`, and every screen uses the same module.
- **A76 — Windows firewall is checked per port, and the Android toolchain installer is opt-in.**
  `pnpm device:prepare` reads the machine's enabled inbound allow rules and reports 4000 (API), 8082
  (Metro), 8083 (tiles) and 8081 (glyphs), then prints ONE elevated `New-NetFirewallRule` for the
  missing ones — the tile port can no longer fail silently. `scripts/device/install-android-tools.ps1`
  prints each package and its approximate size (about 2 GB) and does nothing without `-Confirm`; it
  was dry-run here and not executed.
- **A77 — The home screen's rates are the API's, over its documented window, and null below five
  events.** `GET /providers/me/dashboard` computes acceptance = ACCEPTED / (ACCEPTED + DECLINED +
  EXPIRED) over the last 100 answered offers, and cancellation = provider releases / jobs won over the
  last 100 accepted offers. The app renders the fraction with `formatPercent`; a null rate is "—",
  never 0 %. _If wrong_: the formula is in one controller and one test; the card wording is one key.
- **A78 — Notifications are DERIVED, not stored.** Verification status, open offers and the held job
  are the only facts a provider must act on right now, and they are already rows; the dashboard builds
  the list on read. There is no read/unread state to drift, and a notification disappears when the
  underlying fact does. _If wrong_: a stored notification table would be a migration, not a screen
  change; the client consumes the same shape.
- **A79 — Pre-accept coordinates are coarsened to three decimals (~110 m).** `offers` returns the
  coarsened pickup/destination; the accept answer and both route endpoints return the exact points,
  and the job route is holder-only. The route preview for an OPEN offer is coarsened too, and says so
  in `coarsened`. _If wrong_: a provider could see a house before winning the job — the privacy
  boundary in `docs/SECURITY.md` §5 and the integration assertions on coarsened offers.
- **A80 — The offer's two distances are different numbers and are labelled as such.** The approach
  (`offers.distance_m`, provider → pickup) ranks the offer; the trip (`price_snapshot.distanceMeters`,
  pickup → destination) is what the price is computed from. The card shows both, each with its own ETA,
  in the map's two colours. The audit that found the confusion is `docs/PRICE-AUDIT.md`. _If wrong_:
  the card is a rendering of two server fields; the price never depends on the approach.
- **A81 — The frozen snapshot now carries the engine's breakdown, with no pricing change.** Base,
  distance fare, billable km, multiplier, subtotal, surcharges, min-fare/cap flags and tariff version
  are copied from the quote the engine already produced. Old snapshots have no breakdown and the card
  says so rather than recomputing. The pricing model itself is a pending product decision and was not
  changed in this goal. _If wrong_: the breakdown is additive data; removing it changes no total.
- **A82 — In-app navigation replaces the external hand-off as the primary path.** The job screen
  follows the driver heading-up on the OSRM geometry, shows the next manoeuvre and the remaining
  distance/ETA, re-routes after 50 m off-route for 5 s (throttled to one request per 15 s), and speaks
  the manoeuvre through `expo-speech`. The external map is an overflow action for when routing is
  unavailable. Background tracking is unchanged and still stops with the job. _If wrong_: the overflow
  still opens a map, so a provider is never stranded.
- **A83 — Arrival is detected on the phone and VALIDATED on the server.** The app sends ARRIVED after
  75 m for 10 s; the server re-measures against `ARRIVAL_RADIUS_METERS` (default 150 m) using the
  stored provider position. The manual button sends `manual: true`, which uses
  `ARRIVAL_MANUAL_RADIUS_METERS` (default 500 m) and writes an `audit_log` entry. A refusal
  (`arrival_too_far`, `position_unavailable`) is shown and does not loop. _If wrong_: the env limits
  are the tuning point; the state machine's legal edges do not change.
- **A84 — The bottom bar has five slots and ONE power control.** Status / trips / raised power /
  earnings / account; the power is red off duty and green on duty, disabled until verification. There
  is no app header and no second online switch, so "am I working?" has one answer. Labels sit under
  the icons as their own text nodes. _If wrong_: `BottomBar.render.spec.tsx` names the five slots and
  the power contract.
- **A85 — Modern Standard Arabic only, in one glossary.** `docs/GLOSSARY.ar.md` is the single term per
  concept (and the banned Darija list); the catalog uses it, French is the second column, and later
  apps reuse the file. _If wrong_: wording is a catalog edit, not a flow change; the banned list is
  reviewable line by line.
- **A86 — `expo-speech` is the only new native dependency of this goal.** It is SDK 52's bundled
  version (`~13.0.1`), imported lazily so a build without it stays silent rather than crashing. Every
  other screen works by reloading JS; the voice toggle needs the next native build. _If wrong_: the
  toggle is one button and KL-54 records the build requirement.
- **A87 — Metro must never crawl node_modules `.bin` or `.cache`, and a readability failure is reported
  before Metro starts.** Without watchman, `metro-file-map`'s FallbackWatcher walks node*modules and
  `lstat`s every entry; Windows answered EACCES for a pnpm `.bin` shim after the last install and the
  dev server died with a stack trace naming only that one path. `.bin` contains executable shims Metro
  never bundles, so `resolver.blockList` now prunes those trees (it is passed to the file map as
  `ignorePattern`, and FallbackWatcher filters directories with it before `lstat`). `pnpm
device:doctor` and `device:prepare` walk the tree and print every unreadable entry: `.bin`/`.cache`
  hits are warnings, anything else stops with a clear message. \_If wrong*: Metro starts without those
  shims is proven by the crawl itself; the risk is a real module under `.cache` that Metro needed,
  which no package manager layout produces.
- **A88 — Geometry and route data are treated as untrusted at runtime, not only at compile time.** The
  phone crashed after accept with `Cannot read property 'lat' of undefined` because an older API's
  accept answer had no destination and `distanceMeters(position, undefined)` was called from render.
  Every geo function is total (missing/invalid → `NaN`, `Infinity` or a zero projection), route
  responses are parsed by `api/route.ts` before MapLibre sees them, the job screen accepts a null
  pickup/destination, and it says "waiting for GPS" or "location unavailable" instead of rendering
  nothing. Navigation starts from the live fix, the last stored fix, or the pickup, in that order.
  A screen error boundary around status/map and active-job shows a recoverable Arabic card and records
  the error for dev diagnostics. _If wrong_: the sentinels and parsers are unit-tested; reverting them
  reintroduces the crash for exactly the stale-response shape recorded in KL-53 and reproduced by
  the missing-field render tests.
- **A89 — The dev API is the HOST's compiled output, so freshness means rebuilding dist, not just an
  image.** `compose/docker-compose.yml` bind-mounts `apps/api/dist` and the shared/dispatch `dist`
  trees. On 2026-12-13 the image's `Created` time was newer than the last commit while the mounted
  dist was two days old and the new endpoints returned 404. `device:prepare` and `device:scenario`
  now check the image and dist timestamps against the last API-touching commit and probe the three
  new routes (expecting 401, refusing on 404), printing the exact rebuild commands. _If wrong_: the
  probe is the authority; a fresh dist with an old image still fails only if the image path is used
  without the mounts, which is the non-dev configuration.
- **A90 — The proposal band is keyed by the problem's customer-facing service, not by every capable
  service.** A flat tyre maps to `TYRE_CHANGE` first (`PROBLEM_TO_SERVICE`), and that service ×
  vehicle class row supplies the band for the whole request. A tow truck answering the same flat-tyre
  request sees the tyre-change band. _If wrong_: add a per-offer band chosen by the provider's
  capability; the offer already snapshots its band, so the database change is additive.
- **A91 — "One active proposal per offer" means one row per offer in this version.** Withdrawing
  closes the offer (`WITHDRAWN`) and frees the provider; the driver cannot re-open the same offer to
  undercut their own withdrawn price. The customer can still choose another driver. _If wrong_: allow
  a new ACTIVE row after withdrawal and keep the partial unique index on `(offer_id) WHERE
status='ACTIVE'`.
- **A92 — The customer's decision window equals the proposal TTL.** `PROPOSAL_TTL_SECONDS` (default 60) is both how long a driver's proposal stays active and how long the customer has to choose. When
  every proposal expires, the existing expiry sweep returns the request to `SEARCHING` and runs the
  next round until `MAX_DISPATCH_ROUNDS`. A separate decision timer would be a second clock with no
  user-visible difference.
- **A93 — Display order and budget order are different on purpose.** The customer's list is cheapest
  first, then ETA; a maximum budget picks the soonest ETA at or below the budget, then the cheaper
  price, then the earlier proposal, then the id. Both tails are deterministic so a retry cannot pick
  differently. _If wrong_: the rule lives once in `packages/shared/src/proposals.ts` and its tests.
- **A94 — The market statistic is cached in Redis, not stored in Postgres.** The worker recomputes one
  JSON snapshot every five minutes (30-day window, explicit `PROPOSE` only, 5 proposals / 3 providers
  floor) under `market:stats:v1`, TTL 15 minutes. If Redis is empty or unavailable, clients show "—";
  the guidance never blocks a request. _If wrong_: persist the snapshots in a table for audit; the
  published shape does not change.
- **A95 — Region means the request's `wilaya` label, or `UNKNOWN`.** The label is already computed at
  creation for reporting. A request with no wilaya does not publish a customer-facing cell (the API
  asks for a specific region), but the admin snapshot still counts it under `UNKNOWN`. _If wrong_:
  map the pickup to a wilaya centre at read time; that is a reporting change, not a pricing one.
- **A96 — The dev stack serves host-built `dist/` for all four app containers, and `stack:rebuild` recreates containers instead of building Docker images.** The compose file now bind-mounts `apps/worker/dist` (+ shared/dispatch) and `apps/web-admin/dist` the same way it already mounted the API and customer PWA. `stack:rebuild` builds the host trees, applies migrations and runs `docker compose up -d --force-recreate api worker web-customer web-admin` with `--project-directory <root>` and an absolute `--env-file`. It deliberately does not pass `--build`: Docker's build network on this machine cannot reach the npm registry (ETIMEDOUT from corepack), and a cached image is exactly how a four-week-old UI survived. _If wrong_: a production image build still uses the Dockerfiles; this is the local development stack only.
- **A97 — `pnpm db:migrate` reads the repository root `.env` when `DATABASE_URL` is not already set.** Existing environment variables always win, so a container or CI can still point the CLI elsewhere. A malformed/missing `.env` still fails loudly naming `DATABASE_URL`. _If wrong_: export `DATABASE_URL` explicitly; the schema and migration runner are unchanged.
- **A98 — Android SDK discovery and mock-location order.** Emulator commands look for `ANDROID_HOME`, `ANDROID_SDK_ROOT` and `%LOCALAPPDATA%\Android\Sdk` for `platform-tools/adb.exe` and `emulator/emulator.exe`; `adb emu geo fix` always receives longitude first, latitude second. `emulator:start` defaults to 36.19, 5.41 (Setif), reuses an already-running emulator, and checks the package `dz.roadhelp.provider`. The development APK is fetched from the last EAS development build via `eas-cli build:list --platform android --profile development --limit 1 --json` and its `artifacts.buildUrl`, or built locally with `pnpm device:build`. _If wrong_: pass `--apk` or `--avd` explicitly.
- **A99 — `emulator:drive` means the destination leg from the scenario pickup to its destination.** It fetches the OSRM driving route (never the public demo server) from pickup to destination, samples it at 30 km/h by default (`--speed`, 1 s interval) and emits each `adb emu geo fix`. It first moves to the pickup and dwells 12 s (`--dwell`) so the app's 10 s auto-arrival fires, then waits up to 180 s for the request to reach `LOADING` before driving unless `--no-wait-loading` is passed. Pickup/destination come from the last `device:scenario` state or `--request <uuid>`. _If wrong_: adjust `--dwell`/`--speed`; a non-tow request has no destination and fails with a clear message.
- **A100 — `--auto-select` chooses the cheapest ACTIVE proposal through the real customer selection route.** It is refused unless the running API container has `NODE_ENV=development`; after the provider answers, it waits `--delay-seconds` (default 3) and selects the proposal with the lowest `priceMinor`, tie-breaking by ETA and then creation time. It does not invent a price or bypass the row lock. _If wrong_: the customer PWA can still select manually; pass `--slow` for a slow answer.
- **A101 — `--slow` is a per-request timer fixture, not a stack default change.** While the scenario watcher runs (default 15 min), it renews only that request's `OFFERED` offer and `ACTIVE` proposals in PostgreSQL to `--slow-seconds` (default 600 s) from now, so manual testing does not need hand-written UPDATEs. The `.env` values, container environment and `stack:rebuild` effective check stay at 60 s (`PROPOSAL_TTL_SECONDS=60`, `OFFER_TIMEOUT_SECONDS=60`); `--slow` is refused in production. _If wrong_: stop the watcher and let the request expire normally with the 60-second defaults.
- **A102 — Staleness means container creation time is older than the last git commit touching what the container serves.** `scripts/device/staleness.mjs` maps each of api, worker, web-customer and web-admin to its app, shared workspace packages and compose file; infrastructure containers are printed with creation time but marked `infra (no source check)` so an unrelated compose edit cannot false-flag Postgres. Working-tree edits are not considered; commit before checking. _If wrong_: run `pnpm stack:rebuild` after committing.
- **A103 — The API image `Created` check was removed from the device freshness guard.** The dev API container bind-mounts the host's `dist`, so the image age does not describe served code; the guard now checks host dist mtimes, route probes and the shared container staleness check. `device:prepare` and `device:scenario` both call that check for all four app containers. _If wrong_: the 401-vs-404 route probes remain authoritative for API code.
- **A104 — Customer test login and PWA.** `device:scenario` prints `http://localhost:5173`, the seeded customer `+213555000001`, and `pnpm device:otp +213555000001` for a login code; the scenario itself continues to use a minted dev session and never consumes the OTP rate limit. _If wrong_: use another seeded customer or change the printed phone in the script.

- **A102 — The percentage proposal range is optional and OFF by default (ADR-0018).** `proposal_ranges.enabled` defaults to false for every service × vehicle class; the stored 8000/15000 basis points remain editable but have no effect until an administrator explicitly enables that pair. When enabled, the band applies to the frozen reference and the tariff floor/cap is NOT applied to the proposal. _If wrong_: enable the band per pair in web-admin; the existing rows are already seeded.
- **A103 — The technical proposal ceiling is `PROPOSAL_MAX_DZD` (default 10,000,000 DZD).** It is a malformed-input guard, not a pricing policy; the hard maximum is 21,474,836 DZD so `priceDzd * 100` fits PostgreSQL int4. The API and worker both read the variable, and migration 015's fallback trigger uses 1,000,000,000 minor. _If wrong_: raise the variable up to the hard maximum (beyond that needs a bigint migration) and keep both processes on the same value.
- **A104 — High-price warning uses the lower available threshold.** The server flags a proposal when its price exceeds `PROPOSAL_HIGH_PRICE_MULTIPLE` (default 2) times the reference or, when a published average exists, 2 times that average mean — whichever threshold is lower. The warning is informational and never blocks selection. _If wrong_: change the multiplier; the flag and threshold are returned by `GET /v1/requests/{id}/proposals`.
- **A105 — The provider's unusual-price confirmation is above `PROPOSAL_UNUSUAL_MULTIPLE` (default 3) times the reference.** The server computes `unusualPriceAboveMinor` on every offer so the app threshold changes without a release; the app requires a second tap, it never refuses a valid price. _If wrong_: change the env variable; the server remains authoritative.
- **A106 — Decline-all semantics (ADR-0018).** Declining all cancels every ACTIVE proposal and open offer (append-only status moves), returns `OFFERED -> SEARCHING`, and queues a fresh dispatch round. "Wait" keeps the current search radius and resets exhausted dispatch attempts; "widen" doubles the request's stored `search_radius_m` from the 20 km base, capped at 100 km, and resets attempts. Providers who already saw the request are still not re-offered it. _If wrong_: the base/cap constants in `packages/dispatch/src/proposal.service.ts` and the route behaviour are the tuning points.
- **A107 — Customer decline-all UI is two explicit actions.** The PWA offers "رفض كل العروض والانتظار" (`widenSearch: false`) and "رفض كل العروض وتوسيع البحث" (`widenSearch: true`) only while proposals are shown; both reload the proposal board into the SEARCHING waiting state. No automated decline happens without a tap. _If wrong_: the UI actions map 1:1 to the documented POST route.

- **A108 — The repository is Apache-2.0 with `rimob` as copyright holder (ADR-0019).** The holder comes from `git config user.name` at the time of the licence change; `NOTICE` and `THIRD-PARTY-LICENSES.md` carry the OSM/ODbL, Geofabrik, MapLibre, mapbox-gl-rtl-text, PMTiles and Noto OFL attributions. _If wrong_: update `LICENSE`, `NOTICE` and package metadata together; never remove third-party notices.
- **A109 — EAS project ids are developer-supplied, never committed.** `apps/mobile-provider/app.json` contains no project id; `app.config.js` reads `EAS_PROJECT_ID` from the environment when a cloud build is wanted. _If wrong_: a developer links their own EAS project locally without changing the public repository.
- **A110 — Daily work happens in the clone of the published repository; the pre-publication working copy is an archive.** The archive keeps the original history on the maintainer's machine with no remote, a `pre-push` hook that refuses every push and an untracked `DO-NOT-PUSH.txt`. `AGENTS.md` §9 names the working copy by its `origin` URL rather than by a path because the repository is public. _If wrong_: the archive is still a complete git repository and can be given a remote again — only after its history has been rewritten the way the published one was.
- **A111 — `main` changes only through squash-merged pull requests.** Branch protection requires `quality`, `integration` and `security` on an up-to-date branch and applies to administrators; the owner's standing instruction is that nobody, automated sessions included, pushes to `main`. Auto-merge is not enabled on the repository, so each merge happens by hand once the checks are green. _If wrong_: the protection rule can be changed in the repository settings; the loop documented in CONTRIBUTING §4 changes with it.
- **A112 — Local-only values move between checkouts by hand and are never committed.** The root `.env`, `apps/mobile-provider/.env.local` and the map artefacts under `data/maps/` (OSM extract, OSRM graph, PMTiles, glyphs) are copied into a new clone; the EAS project id is read from the old working copy and set as a user environment variable (`EAS_PROJECT_ID`), never written into a tracked file. _If wrong_: `pnpm quickstart` regenerates `.env`, the map pipeline re-downloads and rebuilds, and a developer links their own EAS project.
- **A113 — A Dependabot alert is classified by what ships, not by GitHub's runtime/development scope.** _runtime-production_ means the package is in the production dependency closure of a shipped artefact (the API process, the worker process, the two web bundles, the mobile JS bundle); Expo CLI, Metro, the config plugins and the dev launcher count as build tooling, not as the mobile bundle. _dev/build-only_ means the package is reachable only from a devDependency or a build step. _unreachable_ means no installed version of the package exists in `pnpm-lock.yaml`. Every alert is classified from the lockfile and every decision is recorded in `docs/DEPENDENCY-ALERTS.md`. _If wrong_: an alert moves between categories and its decision moves with it.
- **A114 — Security overrides never cross a major line and never ride a fresh release.** A `pnpm` override in `pnpm-workspace.yaml` only pins a transitive package to the patched release of the same major its parent already requires, and each pin is the oldest release above the advisory's patched version that is at least a week old. pnpm's minimum-release-age policy (24 h) is a floor, not the target: when pnpm offers to add a `minimumReleaseAgeExclude` entry, the chosen pin is too new. _If wrong_: delete the override line and the parent's own pinned version returns.
- **A115 — A "minor" Dependabot bump is not automatically in scope.** Semver makes every 0.x minor a breaking release, and the toolchain majors (Vite, TypeScript, Expo SDK, React Native) are migrations the owner defers until they are planned. Dependabot pull requests of that kind are closed with the reason; their alerts stay open and are recorded as deferred. _If wrong_: reopen the pull request; `docs/DEPENDENCY-ALERTS.md` is where the decision changes.
- **A116 — The compose smoke and `stack:rebuild` bring up what they check.** Both run `docker compose up -d` for the services they are about to verify (idempotent), including the maps profile when the map artefacts exist, so a check on a machine whose containers were never created — or were removed — cannot fail on a missing `prometheus`, `grafana` or `tileserver`. This is the rule `scripts/dev/quickstart.mjs` already followed. _If wrong_: run `pnpm quickstart` once before the gate; nothing else changes.
