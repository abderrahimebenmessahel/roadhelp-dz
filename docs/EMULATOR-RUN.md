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
