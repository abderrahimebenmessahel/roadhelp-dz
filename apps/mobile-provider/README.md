# Provider app (Expo React Native)

**Status: Phase 4 scaffold.** This directory is intentionally **excluded from the pnpm workspace**
(`pnpm-workspace.yaml` does not list it) so that a root `pnpm install` does not pull roughly a gigabyte
of React Native, Metro and Expo dependencies for code that is a Phase 4 deliverable. That exclusion is
recorded in `docs/KNOWN-LIMITS.md`, and it means **this app is not typechecked, linted, built or
tested by `pnpm verify:quick`** — a fact, not an omission.

## What Phase 4 must deliver here (`docs/ROADMAP.md` §2 Phase 4, backlog B-15)

- Onboarding with document upload (ID, licence, vehicle papers, truck photos) → status
  `PENDING` / `VERIFIED` / `SUSPENDED`.
- Online/offline toggle, and **background location while online or on a job** with a battery-aware
  policy: coarse (≈1 km) when idle, fine when en route.
- Offers with accept/decline and a timeout, answering the exact same concurrency rules as the web
  path (ADR-0015: exactly one `200`, every other caller gets `409 offer_already_taken`).
- Navigation hand-off to a native maps app.
- Job state transitions through the shared state machine, which lives in `@roadhelp/shared`.
- Informational earnings history.
- Staging suggestions from the coarse demand heatmap (never another provider's exact position).

## How to enable it

```bash
pnpm --filter @roadhelp/mobile-provider install   # not wired into the workspace yet, so this is manual
```

Once Phase 4 starts:

1. Add `apps/mobile-provider` to `pnpm-workspace.yaml`.
2. Give it a `package.json` whose `typecheck` uses `expo/tsconfig.base` via
   `@roadhelp/config/tsconfig.react-native.json`.
3. Add `typecheck` / `lint` / `test:unit` scripts so the root `verify:quick` picks it up.
4. Record the removal of the `docs/KNOWN-LIMITS.md` entry (KL-02) in the same commit.

## Conventions that already apply

- Arabic (RTL) is the primary language; French is secondary.
- Every screen's wording comes from the i18n catalog; there are no hard-coded display strings.
- The phone number is the identity (`+213`), and the normalisation rule is `normalizeAlgerianPhone`
  from `@roadhelp/shared`. Do not reimplement it here.
- The provider's own licence and liability position is an unresolved legal question
  (`docs/LEGAL-CHECKLIST.md`): the app must **record** documents, never assert that a licence is valid.
