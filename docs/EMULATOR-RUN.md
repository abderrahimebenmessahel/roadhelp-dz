# Emulator run — provider job flow (2026-12-13)

What was actually run, what it proved, and what still needs a phone. Screenshots are in
[`docs/evidence/`](evidence/).

## 1. Environment

| Item           | Value                                                                                                                                                                               |
| -------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Host           | Windows 10, Docker Desktop 29.9.2, Node 26.13.1                                                                                                                                     |
| Emulator       | AVD `roadhelp_google`, Android 15 (API 35), **Google APIs x86_64** image                                                                                                            |
| Why that image | the default `android-35/default` image has no Google Play services; Expo Location's fused provider fails with `SERVICE_INVALID` and the app correctly showed "location unavailable" |
| App            | local debug APK built with `expo run:android --no-bundler`, JDK 17, `dz.roadhelp.provider`                                                                                          |
| Metro          | port 8082, `pnpm device:prepare -Emulator` (adb was not on PATH, so the app was opened with `roadhelp-provider://expo-development-client/?url=http://10.0.2.2:8082`)                |
| API            | `http://10.0.2.2:4000/v1`, host dist rebuilt and API/worker restarted                                                                                                               |
| Location       | `adb emu geo fix <lng> <lat>`; provider/pickup/destination from `pnpm device:scenario`                                                                                              |

## 2. What was verified end to end

1. **Sign in** with a seeded provider (`+213555000101`) through the real OTP flow — screenshots
   `01-login.png`, `02-login-code.png`.
2. **Home** renders map, today's informational total, both rates from the dashboard, the permissions
   card, the sheet and the five-slot bar; the power control goes red → green — `03-home-offline.png`.
3. **Offer** after `pnpm device:scenario`: both legs, route ETA, the frozen breakdown **with the
   vehicle multiplier** (`معامل فئة المركبة (1,8×)`) and the countdown — `04-offer.png`.
4. **Accept** opens the job screen without a render error; the route starts at the driver's live fix,
   draws the approach leg, shows the manoeuvre banner (15 m turn) and remaining distance/ETA —
   `05-job-navigation.png`.
5. **Start driving** (`بدء التوجه`) then move the mock fix to the pickup: after the 10 s dwell the job
   becomes `ARRIVED` automatically, with no button press — `06-auto-arrival.png`.
6. **Loaded** (`تم تحميل المركبة`): state `LOADING`, the leg chip switches to
   `إلى وجهة العميل`, a new ink route is fetched to the destination, remaining 2.9 km / 4 min —
   `07-loaded-destination.png`.
7. Move the mock fix to the destination: the **finish prompt** appears at 100 m
   (`أنت قريب من الوجهة…`) — `08-finish-prompt.png`.
8. **Finish**: status `DONE`, the app returns Home and today's total becomes 2 184 دج —
   `09-done-home.png`; the earnings tab lists the month's jobs, including the completed one —
   `10-earnings.png`.

The server state was checked directly during the run (`service_requests.status` moved
`OFFERED → ACCEPTED → EN_ROUTE → ARRIVED → LOADING → DONE`).

## 3. Defects found during the run and fixed

| Found                                                                                                                     | Evidence                                                                                                                                                                              | Fix                                                                                                                                                                                    |
| ------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The API container answered **404** for `/providers/me/dashboard` and both route endpoints                                 | unauthenticated probe returned 404 while the image `Created` time was newer than the commit; the host `apps/api/dist` was two days old (compose bind-mounts it)                       | rebuilt shared/dispatch/api/worker dist, restarted API+worker; added `device:prepare`/`device:scenario` freshness checks (image + host dist vs last API commit, and 401-vs-404 probes) |
| Every new request stored a price snapshot **without `breakdown`/`capApplied`**, so the phone said "تفصيل السعر غير متوفر" | `service_requests.price_snapshot` had only `totalMinor/currency/distanceMeters`; `createRequestRow` rebuilt a three-field object even though the POST response carried the full quote | store `{...priced}`; new integration assertion reads the request back from the database, not just the POST answer                                                                      |
| The job screen crashed with `Cannot read property 'lat' of undefined` when the accept answer had no `destination`         | real phone stack; stale API omitted the field                                                                                                                                         | geo functions are total, `api/route.ts` validates route JSON, `ActiveJobScreen` accepts a null pickup/destination and shows waiting/unavailable states; regression render tests        |
| The first route was fetched from the **pickup** before the first GPS fix, producing a 0 m "arrived" banner                | `05` initially showed 0 m / "وصلت إلى الوجهة"                                                                                                                                         | re-route once on the first real fix, from the driver's position                                                                                                                        |
| Auto-arrival and off-route dwell never fired when the driver stopped                                                      | the old code advanced dwell only on the next GPS callback; Android suppresses "too close" deliveries                                                                                  | both are timers keyed to the inside/off-route **boolean**, not to position ticks                                                                                                       |

The render error itself was reproduced in Jest with the stale response shape (undefined pickup and
destination), an empty route, and route 404/500; no real-phone crash was needed to keep it fixed.

## 4. What this run did **not** verify

- **A physical phone or USB device.** No phone was attached; the model is an emulator.
- **The EAS/development APK build in the cloud.** The APK used here was built locally. `pnpm
device:doctor` passes, but the EAS build remains unproven (KL-50).
- **Arabic TTS voice, haptics, the offer sound, and keep-awake.** The emulator has no Arabic TTS
  engine and the audio/haptic path was not heard/felt.
- **Background location service while the app is backgrounded or the screen is off.** The foreground
  flow used mock fixes; Android's background service, battery optimisation, and the permissions card
  were not exercised end to end.
- **A real drive**: continuous GPS, real heading, real off-route at a wrong turn, re-route on a live
  road network, and the 50 m/5 s + 15 s throttle in motion.
- **Manual-arrival success through the UI.** The button was exercised against a position farther than
  the manual limit and produced the specific `arrival_too_far` message; the success path
  (`manual: true`, audit row) is covered by the API integration test and the render test for the
  request body. A second offer did not reach the sheet before its 45 s deadline during the retry.
- **Push/WebSocket offers**, two providers racing for the same offer, and the customer PWA flow.
- **Map tiles in every state**: tiles rendered in most screenshots but the map was briefly blank after
  returning from the job on the emulator; the attribution and camera were correct. This is not
  reproduced in a phone build and is recorded here rather than claimed as fixed.

## 5. Proposal-pricing walk (2026-12-14, ADR-0017)

The same AVD (`roadhelp_google`) and local debug build, against the rebuilt API/worker with
migrations 012–014 applied. Screenshots `11-provider-start.png` … `16-selected-job.png`.

1. Opened the app with the Metro deep link; it restored the session and showed the map. The power
   control went red → green (`11`, `12`).
2. `pnpm device:scenario --lat 36.19 --lng 5.41 --provider +213555000101` created a real request and
   offered it: accident / tow / `POIDS_LOURD`, pickup 3.0 km away by road (`13`).
3. The offer sheet showed the **reference** price (2 184 DZD), both legs, the frozen breakdown, the
   **allowed band** (1 748–3 276 DZD), the market average as `—` (no cell has 5 proposals/3 providers
   in this dev database yet), a whole-dinar input, and both answers (`13`).
4. Entered **2 400 DZD** and sent the proposal (`14`). The sheet became
   **"بانتظار اختيار العميل"**, showing the offer, the reference, a 59-second proposal countdown and
   the withdraw button — it did **not** navigate to a job (`15`).
5. The customer selected the proposal through the API with the seeded customer's session. Within one
   poll the provider app moved to the job screen: "تم قبول المهمة", the customer leg, "بدء التوجه" and
   the GPS-waiting banner (`16`).

**Honesty note:** a human-paced walk cannot tap inside a 60-second proposal window between model
turns, so the offer/proposal `expires_at` was extended in the dev database for observation. The
60-second default itself is asserted by the server tests and the simulator; it was not weakened in
code.

**Defect found during this walk:** the running worker container had been started before the proposal
code was built; its minute sweep still used the pre-ADR-0017 "no OFFERED offer" query and moved the
request to `SEARCHING` while a `PROPOSED` offer existed, so the first selection attempt got
`409 request_not_offered`. Restarting the worker (`docker restart roadhelp-worker`) loaded the current
`dist` (its log now reports proposal and offer expiries) and the same selection succeeded. This is an
environment/stale-process issue, not a schema bug; `device:prepare` already refuses a stale API but
does not restart the worker. Recorded for the operator: **restart the worker after rebuilding it**.
