# Provider app (Expo React Native) — provider redesign

The provider's side of RoadHelp DZ: sign in, get verified, go on duty on a live map, answer an offer,
drive the job, read what it earned, and keep the documents that let the platform dispatch to them.

## Status

**In the pnpm workspace and gated.** `typecheck`, `lint` and `test:unit` run in `pnpm verify:quick`
from the repository root; 77 vitest tests plus 22 Jest render tests cover the logic AND the screens
(React Native's own renderer, native modules mocked).

**Never run on a device or emulator.** This environment has no Android SDK, phone, emulator or Metro
client. Background location, permissions, push, the real MapLibre tiles/glyphs, haptics, audio,
keep-awake and the scroll distances are unverified — `docs/KNOWN-LIMITS.md` KL-41, KL-50 and KL-53
list them one by one. The new native batch requires ONE new EAS development build; the old APK will
crash on the first native import.

## What is here

| Concern                                   | Where                    | Tested by                 |
| ----------------------------------------- | ------------------------ | ------------------------- |
| Session (OTP, keystore, rotating refresh) | `src/api/session.ts`     | `session.test.ts` (8)     |
| Offer deadline, lost race                 | `src/api/offers.ts`      | `offers.test.ts` (9)      |
| Next job step, tow vs on-site             | `src/api/job.ts`         | `job.test.ts` (5)         |
| Tracking policy (precision + cadence)     | `src/api/location.ts`    | `location.test.ts` (7)    |
| Navigation hand-off URLs + failure path   | `src/api/navigation.ts`  | `navigation.test.ts` (7)  |
| Month arithmetic, money, cell order       | `src/api/history.ts`     | `history.test.ts` (6)     |
| Distance + ETA formatting                 | `src/api/format.ts`      | `format.test.ts` (6)      |
| Customer call (holding-only contact)      | `src/api/contact.ts`     | `contact.test.ts` (5)     |
| Catalogue completeness in both locales    | `src/i18n/messages.ts`   | `messages.test.ts` (5)    |
| Accept once, idempotent, failure named    | `src/api/acceptance.ts`  | `acceptance.test.ts` (6)  |
| Failure categories (network/expired/...)  | `src/api/failure.ts`     | via acceptance + screens  |
| Dev call log + connection check           | `src/api/diagnostics.ts` | `diagnostics.test.ts` (6) |

Screens: `AuthScreen`, `HomeScreen` (MapLibre map + online control), `OfferSheet` (countdown ring,
distance, ETA, fixed price, haptics + sound), `ActiveJobScreen` (map, progress, one primary action,
call/navigate/release), `MoneyScreen`, `AccountScreen` (verification + documents + waiting link),
`WaitingPointsScreen`. `src/App.tsx` composes them as THREE tabs: Home, Earnings, Account.

Native modules added in the redesign's native batch (all from SDK 52's `bundledNativeModules.json`):
`@maplibre/maplibre-react-native` 10.4.2, `expo-haptics`, `expo-audio`, `expo-keep-awake`,
`react-native-safe-area-context`, `@react-native-community/netinfo`, `react-native-svg`,
`@expo/vector-icons`. `pnpm device:doctor` passes with the MapLibre config plugin.

Design spec: [`docs/DESIGN.md`](../../docs/DESIGN.md) and the interactive HTML prototype in
[`docs/design/prototypes/`](../../docs/design/prototypes/).

## Running it

```bash
pnpm device:prepare            # LAN: phone + PC on the same Wi-Fi
pnpm device:prepare -Emulator  # emulator: API and tiles via 10.0.2.2
```

The API's address defaults to `http://10.0.2.2:4000/v1` (the Android emulator's alias for the
host); `pnpm device:prepare` writes `EXPO_PUBLIC_API_URL`, `EXPO_PUBLIC_TILES_URL` and
`EXPO_PUBLIC_GLYPHS_URL` into `.env.local`. The map NEVER falls back to a public tile server: without
those two tile variables it shows a card instead (AGENTS.md §4).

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
