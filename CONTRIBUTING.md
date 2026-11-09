# Contributing to RoadHelp DZ

Read [`AGENTS.md`](AGENTS.md) first — it is the constitution and it outranks this file. This file
covers the process; that one covers the rules.

**Before you write any code, read the licence notice.** No licence is granted
([`LICENSE`](LICENSE),
[`docs/ADR/0014-deferred-licence-and-legal-form.md`](docs/ADR/0014-deferred-licence-and-legal-form.md)).
Until the owner decides the terms, contributions cannot be merged; opening a PR is still useful for
review, and it is the way a decision gets recorded rather than implemented.

## 1. Setup

```bash
pnpm install                  # Node 22 (see .nvmrc), pnpm 12
cp .env.example .env          # the only committed env file; fill in local values
pnpm infra:up                 # requires Docker; see docs/KNOWN-LIMITS.md if it is not installed
pnpm verify:quick             # must be green before you start
```

Docker is required for `pnpm verify:full`, the Testcontainers integration tests and Playwright. If
it is missing on your machine, do not fake it — record it.

Two honest caveats before you trust a green checkmark: **Docker is not installed on the current
development machine** (KL-01), and **`verify:quick`'s Prettier step fails on pre-existing files**
(KL-17, lines over the 100-character width). Both belong in `docs/KNOWN-LIMITS.md` until fixed;
do not "fix" them by narrowing the check without a changelog entry saying so.

## 2. Definition of Done (AGENTS.md §3)

A phase is done only when **all** of these hold:

1. `pnpm verify:full` is green (typecheck, lint, format, unit, integration, smoke).
2. New behaviour has tests; a new bug gets its regression test **first**.
3. `code-reviewer` findings are fixed. `security-auditor` runs at the end of phases 1, 2, 5, 6, 7;
   its findings are fixed or deferred with a **dated** entry in `docs/KNOWN-LIMITS.md`.
4. The documents the change invalidates are updated: ARCHITECTURE, DATA-MODEL, API-DESIGN, ROADMAP,
   ASSUMPTIONS, INTEGRATIONS, and an ADR where a decision changed.
5. `docs/PHASE-REPORTS/phase-N.md` exists and contains the **command outputs** as evidence.

"Compiles" is not done. "Looks right" is not done. The command output is done.

## 3. Commits and branches

Conventional Commits, with exactly these types:

```text
feat:  fix:  docs:  refactor:  test:  chore:  build:  ci:  perf:
```

Small commits; the repo must be pushable to a remote at any time. A commit message that needs
"various" or "misc" is doing too much.

## 4. Before you open a pull request

- `pnpm verify:quick` is **green**, locally. A red quick check is a build break, not a warning.
- `pnpm verify:full` is green, or the step that could not run is in
  [`docs/KNOWN-LIMITS.md`](docs/KNOWN-LIMITS.md) with the command you attempted and its output.
- Tests: one behaviour per test, names that read as sentences, Arrange–Act–Assert with a blank line
  between sections. `it('works')` fails review. See [`docs/TEST-STRATEGY.md`](docs/TEST-STRATEGY.md).
- The PR template is filled in, including the **evidence** section with real command output.

## 5. Subagents

Use them deliberately, with self-contained prompts — they cannot create subagents and do not see
project memory.

| Subagent           | When                                        | Expectation                                                                                       |
| ------------------ | ------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| `Explore`          | Before any non-trivial edit                 | Read-only investigation, a map of what exists.                                                    |
| `code-reviewer`    | After each phase and after any risky change | Every finding fixed or explicitly deferred, with a date and an owner.                             |
| `security-auditor` | End of phases 1, 2, 5, 6, 7                 | Findings fixed, or deferred with a dated `docs/KNOWN-LIMITS.md` entry saying who decided and why. |
| `test-engineer`    | Whenever a test is written or repaired      | Real output pasted, never a claim of green.                                                       |

## 6. Recording something as a known limit

A limit is anything that cannot be proven today: a check that will not run, a dependency that is
absent, an integration with no account, a legal question that blocks work, or a claim that has no
measurement behind it. It goes in [`docs/KNOWN-LIMITS.md`](docs/KNOWN-LIMITS.md) with:

- the exact **command** you attempted and what it printed;
- **why** it is not done, with a date;
- the **effect** on the product and on the roadmap;
- **when** it is resolved.

Never delete an entry. Mark it resolved with a date so the history survives review. An entry that
is quietly removed is the one failure mode this register exists to prevent.

## 7. Decisions and ADRs

A decision that is expensive to reverse (framework, data store, auth, money, dispatch concurrency,
licence) gets an ADR in `docs/ADR/`. Copy `docs/ADR/TEMPLATE.md`. Number it next in the sequence,
add a row to `docs/ADR/README.md`, and never edit a decided ADR — supersede it. Money and state
transition changes require an ADR; so does any exclusion from the 100% coverage rule on
`packages/shared`.

## 8. Phase evidence

Every phase closes with `docs/PHASE-REPORTS/phase-N.md` containing the commands and their output,
pasted. If a command could not run, paste the error. Evidence is what a reviewer, the owner and a
partner can check; a summary of what the evidence would have shown is worth nothing.
