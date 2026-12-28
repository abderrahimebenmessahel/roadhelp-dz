# Engineering Constitution — RoadHelp DZ (نجدة الطريق)

Read this file at the start of every task. It is the source of truth for how this repository is built.
Keep it under 150 lines. Every rule here is enforceable; if a rule is wrong, change it here first.

## 1. Mission

RoadHelp DZ is a free, non-profit roadside-assistance and towing platform for Algeria: transparent
fixed pricing, nearest-provider dispatch with live tracking, a crowd-sourced mechanic directory,
and non-towing help (fuel delivery, jump start, tyre change, mobile mechanic). No commission, no bidding.

Built to production quality so it can be shown to a large partner company (e.g. Yassir) and to investors.

## 2. Non-negotiable working rules

1. **Evidence over claims.** Never state that something works without showing a command's output.
   Paste the command and its result. If a check cannot run (no network, no credentials, no Docker),
   say so explicitly in plain words and record it in `docs/KNOWN-LIMITS.md`.
2. **No placeholders.** No `TODO` stubs, no fake success paths, no hard-coded secrets, no empty
   functions with a comment saying "implement later". If a feature is incomplete, it must **fail
   loudly** (throw / return an explicit error) and be listed in `docs/KNOWN-LIMITS.md`.
3. **Boring and free only.** Widely used, open-source, locally runnable. `docker compose up` must bring
   the whole system up at zero cost. No proprietary SaaS dependency in the default path.
4. **Public infrastructure is for development only.** Never use the public OSM tile servers or the
   public OSRM demo server outside a local test. Algeria map data comes from a Geofabrik extract.
5. **Small commits, Conventional Commits** (`feat:`, `fix:`, `docs:`, `refactor:`, `test:`, `chore:`,
   `build:`, `ci:`, `perf:`). The repo must be pushable to a remote at any time.
6. **Types are strict.** `strict: true`, `noUncheckedIndexedAccess: true`, no `any` in application code
   without a written justification in the same file.
7. **Every boundary validates input.** Zod schemas at HTTP handlers, queue jobs, webhooks and
   webhook receivers. Never trust a client, a partner, or a queue payload.
8. **Fail closed.** On ambiguous authorization, deny. On an unhandled error in a request, return a
   generic 500 and log the detail server-side; never leak stack traces, SQL or internal IDs to clients.
9. **`main` is protected; every change lands through a pull request.** Work on a branch, run
   `pnpm verify:quick` locally, open the PR with `gh`, wait until the required checks are green and the
   branch is up to date, then squash-merge (auto-merge when the repository allows it). Never push to
   `main`, never bypass a required check, never force-push a published branch. Loop: CONTRIBUTING §4.
10. **Dependency security fixes stay inside the declared major line.** Patch/minor upgrades or `pnpm`
    overrides to a patched release of the same major only; a 0.x "minor" counts as a major. A toolchain
    major (Vite, TypeScript, Expo SDK, React Native) is a deliberate migration, never a side effect.
    Never dismiss a reachable alert; every decision is recorded in `docs/DEPENDENCY-ALERTS.md`.

## 3. Definition of Done (per phase)

A phase is done only when **all** of the following hold:

- `pnpm verify:full` is green (typecheck, lint, format, unit, integration, smoke e2e).
- New behaviour has tests. New bugs have a regression test first.
- `code-reviewer` findings are fixed; `security-auditor` runs at the end of phases 1, 2, 5, 6 and 7
  and its findings are fixed or explicitly deferred with a dated entry in `docs/KNOWN-LIMITS.md`.
- Docs that the change invalidates are updated (ARCHITECTURE, DATA-MODEL, API-DESIGN, ADR, ROADMAP).
- `docs/PHASE-REPORTS/phase-N.md` exists and contains the **command outputs** as evidence.

## 4. Tooling commands

```bash
pnpm install              # one-time setup
pnpm quickstart           # cold start: deps, .env, build, DB + Redis, migrate, seed, start the apps
pnpm stack:rebuild        # rebuild host dist, migrate, recreate api/worker/web containers
pnpm verify:quick         # typecheck + lint + fast unit tests (also enforced by a Stop hook)
pnpm verify:full          # everything, including integration and e2e (requires Docker running)
pnpm dev                  # api + worker + web apps in watch mode
pnpm infra:up             # docker compose up (postgres, redis, apps, exporters, prometheus, grafana)
pnpm db:migrate           # apply migrations
pnpm seed                 # realistic seed data
pnpm simulate             # fake providers moving on real roads + fake requests
gh pr create && gh pr checks --watch && gh pr merge --squash --delete-branch   # how main changes
```

## 5. Architecture at a glance

- **Monorepo**, pnpm workspaces, TypeScript everywhere. See `docs/ARCHITECTURE.md`.
- **Apps**: `api` (NestJS), `worker` (BullMQ), `web-customer` (React PWA), `web-admin` (React),
  `mobile-provider` (Expo React Native).
- **Packages**: `shared` (domain types, tariff rules, state machine), `api-client` (generated from OpenAPI),
  `ui` (design system), `config` (tsconfig/eslint presets).
- **Data**: PostgreSQL + PostGIS. **Queues/cache/pubsub**: Redis (BullMQ, rate limits, presence).
- **Storage**: MinIO (documents, photos). **Routing**: self-hosted OSRM. **Tiles**: PMTiles + MapLibre.
- **Integrations** sit behind ports/adapters with config via env and HTTP-mock contract tests.
  See `docs/INTEGRATIONS.md` for what is verified against a live provider and what is not.
- **Money**: prices are computed server-side only. The client never sends a price.
  Extra charges exist only through an auditable admin-approved flow.

## 6. Money, safety and privacy rules that override convenience

- The customer sees a fixed price **before** confirming. A provider cannot change it.
- Location data is minimised (store what dispatch needs, at the precision dispatch needs) and purged
  by a retention job. See `docs/SECURITY.md`.
- Emergency numbers (Protection Civile 14, Gendarmerie 1055, Police 17, SAMU 14) are configurable,
  never hard-coded in UI strings, and reachable through native `tel:` links.
- The SOS action must work offline: it uses the phone's native `sms:` and `tel:` links, not the network.
- A request state machine with **only** legal transitions lives in `packages/shared`. Illegal transitions
  must throw, not be silently ignored.
- Two providers must never accept the same job. Concurrency is enforced in the database
  (transaction + row lock / conditional update), not only in application code.

## 7. Subagents

Use them deliberately; they work with isolated context and in parallel.

- `Explore` — read-only investigation before any non-trivial edit.
- `code-reviewer` — after each phase and after any risky change.
- `security-auditor` — at the end of phases 1, 2, 5, 6, 7.
- `test-engineer` — to write and repair tests (unit, integration, e2e) and report real output.

A subagent cannot create subagents and cannot see project memory, so its prompt must be self-contained.

## 8. Language and locale

Arabic (RTL) is the primary language; French is secondary and close to Algerian Darija in wording.
All user-facing strings go through i18n message catalogs (no hard-coded display text).
Numbers, distances and times are locale-formatted; phone numbers use `+213` format.

## 9. Working copy and where local values live

- Work only in the clone whose `origin` is `https://github.com/abderrahimebenmessahel/roadhelp-dz.git`.
  Check it first (`git remote get-url origin`); start each task with `git fetch` and `git status`.
- A pre-publication working copy with the **original** history exists on the maintainer's machine.
  It is an archive, not a working copy: no remote, a `pre-push` hook that refuses every push and an
  untracked `DO-NOT-PUSH.txt`. Never edit, commit, push or "repair" it, and never copy tracked files
  from it. If a session starts there, switch to the clone before doing anything else.
- Local-only files move by hand and are never committed: the root `.env`, `apps/mobile-provider/.env.local`
  and the git-ignored map artefacts under `data/maps/`. The EAS project id is a user environment
  variable (`EAS_PROJECT_ID`), never a file in this repository.
- The repository is public: no maintainer paths, machine names or personal data in tracked files.
  Machine-specific facts belong in the agent's memory or in the archive's untracked notes.

## 10. What to do when unsure

State your assumption in `docs/ASSUMPTIONS.md`, continue, and flag it in your summary.
Do not stop to ask more than 5 questions per phase; do not invent facts — mark them as unverified.
