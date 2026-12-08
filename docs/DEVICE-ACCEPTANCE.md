# Device acceptance — the provider app on your own Android phone

This is the checklist the Phase 4 report owes: the provider app has never run on a phone in this
development environment (KL-41). Follow it on your own Android device; each step says what to do,
what a PASS looks like, and where the evidence lives. Do not mark a step PASS from memory — write the
observed result.

The app talks to **your PC's** API and map, not to the internet. That is the point: no public service
is involved. A phone cannot reach your PC's `127.0.0.1`, so one of the two connection methods below is
required.

## 0. Before you start

- A PC with this repository checked out and Docker Desktop running.
- `pnpm install` has been run; `pnpm infra:up` (or `docker compose up -d`) is up and healthy:
  `docker ps` shows `roadhelp-api`, `roadhelp-postgres`, `roadhelp-redis`, `roadhelp-tileserver`.
- Seed data exists: `pnpm seed` (or `pnpm infra:seed`). It creates the customer, the admin, and the
  providers the app signs in as.
- Expo Go installed on the phone (Play Store), same major SDK as the app (Expo SDK 52).
- The phone and the PC on the same Wi-Fi network.

### Choose how the phone reaches the API

**A. USB cable (recommended; no firewall or IP changes).** Connect the phone with USB debugging on
and run:

```bash
adb reverse tcp:4000 tcp:4000
```

Then start the app with the device-local address:

```bash
cd apps/mobile-provider
EXPO_PUBLIC_API_URL=http://127.0.0.1:4000/v1 pnpm start
```

(`adb reverse` makes the PHONE's 4000 port reach the PC's 4000. Metro's own port is forwarded by
Expo automatically.)

**B. Same Wi-Fi (no cable).** The compose stack binds the API to `127.0.0.1` only, so first expose it
on the LAN for the duration of this test — edit `compose/docker-compose.yml`'s `api` ports to
`"4000:4000"`, then `pnpm infra:up` again — and find your PC's LAN address (`ipconfig`, the IPv4 of
the Wi-Fi adapter). Start the app with:

```bash
cd apps/mobile-provider
EXPO_PUBLIC_API_URL=http://192.168.1.23:4000/v1 pnpm start   # your IP, not this one
```

Allow inbound TCP 4000 and 8081 in Windows Firewall when prompted. **Put the port binding back to
`127.0.0.1:4000:4000` when the test is over** — a development API on the LAN is not something to
leave running.

Scan the QR code with Expo Go. The app opens on the sign-in screen.

## 1. Sign in (OTP)

| Do                                                                        | Expected PASS                                                                                 | Note                                                    |
| ------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------- | ------------------------------------------------------- |
| Enter a seeded provider phone, e.g. `+213555000101`, and tap "أرسل الرمز" | the code field appears; the API container log shows `[otp:console] code for +213555000101`    | read the code with `docker logs --tail 50 roadhelp-api` |
| Enter that code and tap "تحقّق"                                           | the five tabs appear (status, offers, job, money, waiting) and the header says "مزوّد الخدمة" |                                                         |
| Open the app switcher and return                                          | still signed in (the keystore held the pair)                                                  |                                                         |
| Sign out, sign in again                                                   | the OTP flow works a second time; the previous session does not linger                        |                                                         |

FAIL notes to capture: the exact error text, whether the code field appeared, and the last 30 lines of
`docker logs roadhelp-api`.

## 2. Verification status and documents

| Do                                                        | Expected PASS                                                                                                                                                                                                                                                                                             |
| --------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Open the status tab                                       | the provider's status is shown in Arabic: "متحقّق، تخدم" for the seeded VERIFIED providers, "التحقق ما تمّش" for a PENDING one                                                                                                                                                                            |
| For a PENDING provider, tap "حمّل وثيقة" and pick any PDF | either the upload completes and the requirement becomes "قيد المراجعة", or the app says storage is unavailable. MinIO is not running in this environment (KL-43): the API uses the in-memory adapter, and with `DOCUMENT_STORAGE=memory` the pre-signed PUT has nowhere real to go. Record which happened |
| Approve a document as admin and reopen the tab            | the requirement state changes without reinstalling the app                                                                                                                                                                                                                                                |

The sentence "المنصة تسجّل اللي راجعته الإدارة…" must be visible: the platform records a review, it
does not claim a licence is valid (docs/LEGAL-CHECKLIST.md §3).

## 3. Online/offline and location permissions

| Do                                                       | Expected PASS                                                                                 |
| -------------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| Tap the availability switch                              | the header switches to "متصل"; the API has `is_online = true` for this provider               |
| Tap it again                                             | "غير متصل"; the API has `is_online = false`                                                   |
| Tap the switch with location permission denied           | Android asks for location; refusing it must show a warning and must NOT claim tracking works  |
| Grant foreground location, stay online, wait 2–3 minutes | a coarse position is written: `SELECT last_position_at FROM providers WHERE id = …` is recent |

## 4. Offers: accept, decline, timeout, lost race

The seeded providers do not have live requests in front of them by default. Create one against the
same region from the customer flow or with the simulator (`pnpm simulate`), or accept the test data
from a previous simulator run.

| Do                                                    | Expected PASS                                                                           |
| ----------------------------------------------------- | --------------------------------------------------------------------------------------- |
| When an offer arrives, read the countdown             | it counts down from the SERVER's `expiresAt`, not from when the screen opened           |
| Tap "قبول"                                            | the job tab opens with the request; the customer's tracking screen shows this provider  |
| On a second offer, tap "رفض"                          | the offer disappears and the provider is free for the next round                        |
| Let an offer expire without tapping                   | the card shows "انتهى الوقت" and the accept button is disabled (the server refuses too) |
| Tap accept on an offer another phone already accepted | "خداه ميكانيكي آخر" — a lost race, not a generic error                                  |

## 5. Navigation hand-off

| Do                                               | Expected PASS                                                                                       |
| ------------------------------------------------ | --------------------------------------------------------------------------------------------------- |
| On a held job in "في الطريق", tap "افتح الملاحة" | Google Maps (or the device's maps app) opens TURN-BY-TURN at the pickup coordinates, with no prompt |
| On a device with no maps app                     | the app says "ما كاينش تطبيق ملاحة على الجهاز" and the coordinates remain readable on screen        |

Check the URL that leaves the app: it must carry coordinates only — no request id, no customer name
(docs/SECURITY.md §3-I).

## 6. Job states, including LOADING

| Do                                                                                              | Expected PASS                                                            |
| ----------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------ |
| Move the job: "نطلعت للطريق" → "وصلت" → for a tow truck "حمّلت العربية" → "كملت"                | each tap advances exactly one legal state; the customer's screen follows |
| For a vulcanisateur/mobile mechanic, after "وصلت" the next button is "بديت الخدمة" (no LOADING) | the class decides the step, not a hard-coded sequence                    |
| Tap "نطلق الخدمة" on a held job                                                                 | the request returns to the search and the customer is re-matched         |

## 7. Background location (the step a desk cannot verify)

| Do                                                                                        | Expected PASS                                                                               |
| ----------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| With a job held, grant "Allow all the time" and disable battery optimisation for Expo Go  | the permission prompt appears exactly as Android words it; you must SEE it                  |
| Put the phone in your pocket / turn the screen off for 5 minutes while driving or walking | `providers.last_position_at` keeps updating (active cadence: one every ~5 s, five decimals) |
| While idle and online, wait 5 minutes                                                     | updates arrive every ~2 minutes at three decimals                                           |
| Go offline                                                                                | updates stop; the subscription is torn down                                                 |

Query the evidence on the PC:

```bash
docker exec roadhelp-postgres psql -U roadhelp -d roadhelp -c \
  "SELECT last_position_at, round(ST_Y(last_position::geometry)::numeric, 5) lat,
          round(ST_X(last_position::geometry)::numeric, 5) lng
     FROM providers ORDER BY last_position_at DESC NULLS LAST LIMIT 3;"
```

PASS requires timestamps moving while the app is backgrounded. If Android suspends the app, record
the model, Android version and what you saw; that is the value of this checklist.

## 8. Earnings and waiting points

| Do                         | Expected PASS                                                                                                      |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| Open the money tab         | the month's completed jobs and their sum, from the API; "هاذا الرقم إعلامي…" is visible (no commission, no payout) |
| Move to the previous month | the previous month's total, or the empty-month sentence                                                            |
| Open the waiting tab       | up to eight cells with request counts; no other provider's position is shown, only aggregated demand               |

## 9. Push notifications

**Not built in Phase 4.** The app has no push registration. A PASS here is "not applicable — no push
surface exists", and the checklist item is closed when Phase 6 adds it.

## 10. What to record

Copy this table into the phase report or an issue and fill it with what you OBSERVED:

| #   | Step                                           | Pass / Fail / Blocked | Evidence (screenshot, log line, SQL row) |
| --- | ---------------------------------------------- | --------------------- | ---------------------------------------- |
| 1   | OTP sign-in and restore                        |                       |                                          |
| 2   | Document upload or storage-unavailable message |                       |                                          |
| 3   | Online/offline and permission prompt           |                       |                                          |
| 4   | Offer accept / decline / expiry / lost race    |                       |                                          |
| 5   | Navigation hand-off                            |                       |                                          |
| 6   | Job states incl. LOADING vs IN_PROGRESS        |                       |                                          |
| 7   | Background location while screen off           |                       |                                          |
| 8   | Earnings and waiting points                    |                       |                                          |
| 9   | Push (N/A)                                     |                       |                                          |
| 10  | Arabic RTL layout on a real screen             |                       |                                          |

When every row has evidence, close KL-41 in `docs/KNOWN-LIMITS.md` and record the device model and
Android version beside the result. Until then the app's device behaviour stays **unverified**, no
matter how many tests are green.
