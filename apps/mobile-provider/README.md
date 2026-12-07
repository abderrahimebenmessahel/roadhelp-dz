# Provider app (Expo React Native) — Phase 4

The provider's side of RoadHelp DZ: sign in, get verified, go on duty, answer offers, drive the job,
read what it earned, and see where the next job is likely.

## Status

**In the pnpm workspace and gated.** `typecheck`, `lint` and `test:unit` run in `pnpm verify:quick`
from the repository root; 44 unit tests across 7 files cover every decision the app makes.

**Never run on a device.** This environment has no phone, emulator or Metro client. Background
location, the runtime permission prompts, push, and the native navigation hand-off are therefore
unverified — `docs/KNOWN-LIMITS.md` KL-41 lists them one by one. No screen is rendered by a test
either (KL-42), because React Native's own Flow-typed source cannot be parsed by vitest without a
second toolchain; the logic lives outside the components precisely so it can still be tested.

## What is here

| Concern                                   | Where                   | Tested by                |
| ----------------------------------------- | ----------------------- | ------------------------ |
| Session (OTP, keystore, rotating refresh) | `src/api/session.ts`    | `session.test.ts` (8)    |
| Offer deadline, lost race                 | `src/api/offers.ts`     | `offers.test.ts` (9)     |
| Next job step, tow vs on-site             | `src/api/job.ts`        | `job.test.ts` (5)        |
| Tracking policy (precision + cadence)     | `src/api/location.ts`   | `location.test.ts` (7)   |
| Navigation hand-off URLs                  | `src/api/navigation.ts` | `navigation.test.ts` (3) |
| Month arithmetic, formatting, cell order  | `src/api/history.ts`    | `history.test.ts` (7)    |
| Catalogue completeness in both locales    | `src/i18n/messages.ts`  | `messages.test.ts` (5)   |

Screens: `AuthScreen`, `StatusScreen` (documents + upload), `OffersScreen`, `JobScreen`,
`MoneyScreen`, `WaitingPointsScreen`, composed by `src/App.tsx` with one availability toggle.

## Running it

```bash
pnpm --filter @roadhelp/mobile-provider start
```

The API's address defaults to `http://10.0.2.2:4000/v1` (the Android emulator's alias for the
host); override it with `EXPO_PUBLIC_API_URL` when a physical phone must reach the compose stack
over the LAN. The default is reasoned from the emulator's documented network layout and is
**unverified** here (KL-41).

## The rules the app keeps

- The phone number is the identity; there is no password, and no screen says whether a number exists.
- A provider is not dispatchable until an administrator has reviewed their documents; the online
  toggle stays off for `PENDING`/`SUSPENDED`, and the server enforces eligibility again per round.
- The access token lives in the device keystore; the refresh token rotates on every use and a
  refused refresh signs out.
- Positions are coarse and slow while idle, fine and frequent only while a job is held, and the
  screen shows the precision the SERVER applied.
- A lost accept race is `409 offer_already_taken` and the app says so; it never retries.
- Earnings are informational: no commission, no payout, no fee.
- Waiting points are an aggregate of demand, never another provider's position.
- Documents are recorded, never asserted valid (docs/LEGAL-CHECKLIST.md §3).
