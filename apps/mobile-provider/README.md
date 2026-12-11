# Provider app (Expo React Native) — provider redesign

The provider's side of RoadHelp DZ: sign in, get verified, go on duty on a live map, answer an offer,
drive the job, read what it earned, and keep the documents that let the platform dispatch to them.

## Status

**In the pnpm workspace and gated.** `typecheck`, `lint` and `test:unit` run in `pnpm verify:quick`
from the repository root; the vitest suite covers the logic and 33 Jest render tests cover the screens
(React Native's own renderer, native modules mocked).

**The UI has not been run on hardware by the agent.** This environment has no Android SDK, phone or
emulator. Background location, permissions, the real MapLibre tiles/glyphs, haptics, audio, the Arabic
TTS voice, keep-awake and the drag distances are unverified — `docs/KNOWN-LIMITS.md` KL-50, KL-53,
KL-54 and KL-55 list them. The expo-speech addition requires ONE new EAS development build; the old
APK keeps working without voice because the module is imported lazily.

## What is here

| Concern                                    | Where                    | Tested by                 |
| ------------------------------------------ | ------------------------ | ------------------------- |
| Session (OTP, keystore, rotating refresh)  | `src/api/session.ts`     | `session.test.ts` (8)     |
| Offer deadline, lost race                  | `src/api/offers.ts`      | `offers.test.ts` (9)      |
| Next job step, tow vs on-site              | `src/api/job.ts`         | `job.test.ts` (5)         |
| Tracking policy (precision + cadence)      | `src/api/location.ts`    | `location.test.ts` (7)    |
| Navigation hand-off URLs + failure path    | `src/api/navigation.ts`  | `navigation.test.ts` (7)  |
| Month arithmetic, money, cell order        | `src/api/history.ts`     | `history.test.ts` (6)     |
| Distance, ETA, money, percent formatting   | `src/api/format.ts`      | `format.test.ts` (12)     |
| Geometry: haversine, projection, off-route | `src/api/geo.ts`         | `geo.test.ts` (7)         |
| Next manoeuvre, arrival/off-route dwell    | `src/api/guidance.ts`    | `guidance.test.ts` (10)   |
| Customer call (holding-only contact)       | `src/api/contact.ts`     | `contact.test.ts` (5)     |
| Catalogue completeness in both locales     | `src/i18n/messages.ts`   | `messages.test.ts` (5)    |
| Accept once, idempotent, failure named     | `src/api/acceptance.ts`  | `acceptance.test.ts` (6)  |
| Failure categories (network/expired/...)   | `src/api/failure.ts`     | via acceptance + screens  |
| Dev call log + connection check            | `src/api/diagnostics.ts` | `diagnostics.test.ts` (6) |

Screens: `AuthScreen`; `HomeScreen` (map, bell/earnings/menu overlay, permissions card, draggable
sheet with the server's rates, locate); `OfferSheet` (two legs, countdown ring, frozen breakdown,
haptics + sound); `ActiveJobScreen` (heading-up follow, manoeuvre banner, remaining distance/ETA,
auto/manual arrival, finish prompt, voice, one primary action, call/overflow/release); `TripsScreen`;
`MoneyScreen`; `AccountScreen` (verification + documents + waiting link); `WaitingPointsScreen`.
`src/App.tsx` composes them as FOUR tabs plus the raised power: Status, Trips, Earnings, Account.

Native modules (all from SDK 52's `bundledNativeModules.json`): `@maplibre/maplibre-react-native`
10.4.2, `expo-haptics`, `expo-audio`, `expo-keep-awake`, `expo-location`, `expo-speech` ~13.0.1,
`react-native-safe-area-context`, `@react-native-community/netinfo`, `react-native-svg`,
`@expo/vector-icons`. `pnpm device:doctor` passes 18/18 with the MapLibre config plugin and resolves
`ExpoModulesPackage` from the generated Android project.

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
