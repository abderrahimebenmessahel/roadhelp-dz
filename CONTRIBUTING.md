# Contributing to RoadHelp DZ

Read [`AGENTS.md`](AGENTS.md) first — it is the engineering constitution and outranks this file.
This file covers the process; that one covers the technical rules.

By contributing you agree that your contribution is licensed under the **Apache License 2.0**
([`LICENSE`](LICENSE)) and that you sign off the Developer Certificate of Origin (DCO) below.

## 1. Setup

Requirements: Node.js 22 LTS (`.nvmrc`), pnpm 9+ (CI pins 12.18.0), Docker Desktop (Linux engine).
Git Bash/WSL is needed for the map pipeline scripts on Windows.

```bash
git clone https://github.com/abderrahimebenmessahel/roadhelp-dz.git
cd roadhelp-dz
pnpm quickstart        # installs deps if needed, writes .env, builds, starts DB/Redis, migrates, seeds, starts apps
pnpm verify:quick      # must be green before you start
```

For routing/map/e2e work also build the git-ignored map artefacts:

```bash
pnpm maps:download && pnpm maps:osrm && pnpm maps:tiles && pnpm maps:glyphs
```

The browser suites also need the Chromium build that matches the pinned `@playwright/test`. Nothing
installs it for you — run this once per machine and again whenever that version changes:

```bash
pnpm --filter @roadhelp/web-customer exec playwright install chromium
```

The local Compose stack is development-only: ports bind `127.0.0.1`, `.env.example` has development
placeholders, and console OTP delivery is refused in production. Never commit a real `.env`, token,
keystore, APK/AAB, OSM extract, tile, log or personal data.

Moving an existing machine to a fresh clone? Copy only the git-ignored local files by hand — the root
`.env`, `apps/mobile-provider/.env.local` and the map artefacts under `data/maps/` (so nothing is
re-downloaded or re-built) — and stop the old clone's Compose project first: the containers bind-mount
`dist/` folders of the checkout that created them. The EAS project id is a **user environment
variable** (`EAS_PROJECT_ID`), never a file in the repository.

## 2. Definition of Done

A change is done only when:

1. `pnpm verify:quick` is green.
2. `pnpm verify:full` is green for changes touching integration, dispatch, pricing, API, database or
   browser flows (or the step that could not run is recorded in `docs/KNOWN-LIMITS.md` with its
   error output).
3. New behaviour has tests; a bug fix has a regression test that fails without the fix.
4. A change in money, pricing, concurrency, privacy, security or architecture is recorded in an ADR
   and the affected docs (`ARCHITECTURE`, `DATA-MODEL`, `API-DESIGN`, `SECURITY`, `PRD`,
   `ASSUMPTIONS`, `KNOWN-LIMITS`) are updated in the same pull request.
5. `pnpm license:scan` reports zero incompatible/unknown licences when dependencies change.
6. The pull request contains **real command output** as evidence, not a summary of what it "should"
   show.

## 3. Commits, DCO and branches

Use **Conventional Commits** with a scope where useful:

```text
feat(pricing): ...
fix(dispatch): ...
docs(open-source): ...
refactor(api): ...
test(web-customer): ...
chore(repo): ...
build(deps): ...
ci: ...
perf(dispatch): ...
```

Rules:

- Small, focused commits; do not mix refactoring with behaviour changes; the repo must be pushable
  at any time.
- Every commit that contains a contribution must carry a **DCO sign-off**:

  ```bash
  git commit -s -m "feat(scope): concise summary"
  ```

  This appends:

  ```text
  Signed-off-by: Your Name <your-email@example.com>
  ```

  The sign-off certifies the Developer Certificate of Origin 1.1
  (<https://developers.google.com/open-source/dco>): you have the right to submit the contribution
  under the project's Apache-2.0 licence. Use your real name and a reachable email; the project does
  not require a CLA.

- Branch from `main`, keep pull requests focused, rebase on `main` before requesting review.
  Never force-push a shared/public branch once it is published — or `main` at any time (§4).
- Do not commit generated artefacts (`dist/`, `node_modules/`, maps, logs, APKs, `.env`, device
  sessions, keystores).
- The repository is public: no personal paths, machine names or local identifiers in tracked files.

## 4. Pull requests — the only way `main` changes

`main` is protected. The three required checks (`quality`, `integration`, `security`) must pass on an
up-to-date branch, and the rule applies to administrators too, so there is no direct push to `main`
for anyone — humans, bots or automated agents alike. The loop:

```bash
git switch main && git pull --ff-only
git switch -c fix/short-description       # never commit on main
# … make the change …
pnpm verify:quick                         # must be green before the PR is opened
git commit -s -m "fix(scope): concise summary"
git push -u origin fix/short-description
gh pr create --fill                       # paste real command output in the evidence block
gh pr checks --watch                      # quality, integration, security
gh pr merge --squash --delete-branch      # auto-merge is not enabled on this repository
git switch main && git pull --ff-only
```

- **Out of date with the base branch?** Strict protection refuses the merge. Run
  `gh pr update-branch <number>` (or rebase) and let the checks run again; never bypass them.
- **One pull request, one reviewable change.** A dependency fix, a script fix and a documentation
  change are three pull requests. Dependency pull requests that touch the same lockfile are stacked
  (each branch based on the previous one) and merged in order.
- **Dependabot pull requests follow the same rule:** merge when green and in scope, otherwise close
  it with the reason in a comment. A "minor" bump of a 0.x package (semver §4: a 0.x minor is a
  breaking release) or a toolchain major (Vite, TypeScript, Expo SDK, React Native) is out of scope
  unless that migration is planned — `docs/DEPENDENCY-ALERTS.md` holds the current decisions.

Then:

- Fill in [`.github/PULL_REQUEST_TEMPLATE.md`](.github/PULL_REQUEST_TEMPLATE.md) including the
  evidence block with actual output of `pnpm verify:quick` and, when applicable, `pnpm verify:full`,
  `pnpm license:scan` and the secret scan.
- Link the issue/roadmap item (backlog ids are in `docs/ROADMAP.md`).
- Keep the change reviewable; explain trade-offs and anything intentionally not done in
  `docs/KNOWN-LIMITS.md`.
- A maintainer reviews and CI must pass. The CI workflow runs lint, typecheck, formatting, unit
  tests, integration tests with services, secret scanning and the licence scan.

## 5. Code and test expectations

- TypeScript strict (`strict: true`, `noUncheckedIndexedAccess: true`); avoid `any` in application
  code (if unavoidable, justify it in the same file).
- Validate every boundary (HTTP, queue, webhooks) with Zod. Money and state transitions live in
  `packages/shared` / `packages/dispatch` — do not duplicate them in clients.
- Tests: Arrange–Act–Assert, one behaviour per test, names that read as sentences. Unit tests live
  beside the code; integration tests use real PostgreSQL/PostGIS and Redis; browser flows use
  Playwright.
- User-facing strings go through i18n catalogs (Arabic first, French second); no hard-coded display
  text.
- No placeholders or fake success paths: an incomplete feature must fail loudly and be recorded in
  `docs/KNOWN-LIMITS.md`.

## 6. Security and conduct

- **Do not open a public issue for a vulnerability.** Use GitHub **Security → Report a
  vulnerability**; see [`SECURITY.md`](SECURITY.md).
- Be respectful and follow [`CODE_OF_CONDUCT.md`](CODE_OF_CONDUCT.md). Report conduct concerns
  privately to the maintainers through GitHub, never in a public thread.
- Never include real phone numbers, locations, ID documents, tokens, EAS project ids or personal
  data in issues, tests, fixtures, screenshots or commit messages. Seed/test numbers (`+213555…`)
  are clearly fake and fine.

## 7. Development loops

- Web/API/worker: `pnpm dev` (watch mode) or `pnpm quickstart` (built stack).
- Database: `pnpm db:migrate`, `pnpm db:reset` (destructive local reset), `pnpm seed`.
- Provider emulator/phone: [`docs/EMULATOR-RUN.md`](docs/EMULATOR-RUN.md) and
  [`docs/DEVICE-ACCEPTANCE.md`](docs/DEVICE-ACCEPTANCE.md).
- Map pipeline: [`docs/MAP-PIPELINE.md`](docs/MAP-PIPELINE.md).

Thank you for helping build free roadside assistance for Algeria.
