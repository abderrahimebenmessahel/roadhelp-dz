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

**Honesty note (2026-12-14):** a human-paced walk cannot tap inside a 60-second proposal window
between model turns, so the offer/proposal `expires_at` was extended in the dev database for
observation. The 60-second default itself is asserted by the server tests and the simulator; it was
not weakened in code. Since 2026-12-18 the defaults are restored/verified at 60 s by
`pnpm stack:rebuild`, and `pnpm device:scenario --slow` provides the same per-request timer fixture
without hand-written SQL.

**Defect found during this walk:** the running worker container had been started before the proposal
code was built; its minute sweep still used the pre-ADR-0017 "no OFFERED offer" query and moved the
request to `SEARCHING` while a `PROPOSED` offer existed, so the first selection attempt got
`409 request_not_offered`. Restarting the worker (`docker restart roadhelp-worker`) loaded the current
`dist` (its log now reports proposal and offer expiries) and the same selection succeeded. This is an
environment/stale-process issue, not a schema bug; `device:prepare` already refuses a stale API but
does not restart the worker. Recorded for the operator: **restart the worker after rebuilding it**.

## 6. One-command local loop (2026-12-18)

The whole local loop is now one command per step. **Emulator first, real phone second.**

### 6.1 Emulator flow (Windows)

One-time prerequisites: `.env` at the repository root, an AVD with a **Google APIs x86_64** image
(default images have no Google Play services and Expo Location fails with `SERVICE_INVALID`), and
the development APK `dz.roadhelp.provider`. If the APK is missing, `pnpm emulator:start` prints how
to fetch the last EAS development build (`eas-cli build:list --platform android --profile development
--limit 1 --json`, download `artifacts.buildUrl`) or pass a local APK with
`--apk apps/mobile-provider/android/app/build/outputs/apk/debug/app-debug.apk`.

Run in this order, in PowerShell at the repository root:

```powershell
pnpm stack:rebuild
pnpm emulator:start -Avd roadhelp_google --lat 36.19 --lng 5.41
pnpm device:scenario --lat 36.19 --lng 5.41 --auto-select
```

What happens:

1. `pnpm stack:rebuild` builds shared, dispatch, api, worker, web-customer and web-admin, runs
   pending migrations with the root `.env`, recreates api/worker/web-customer/web-admin with
   `--project-directory <root>` and an absolute `--env-file`, waits for healthy +
   `GET /v1/health/ready -> 200 ready`, prints the effective timer values from the running api and
   worker (must be `PROPOSAL_TTL_SECONDS=60 OFFER_TIMEOUT_SECONDS=60`), and prints every container's
   creation time plus a STALE/OK verdict against the last commit touching what it serves.
2. `pnpm emulator:start` (omit `-Avd` to start the first listed AVD) finds the SDK (`ANDROID_HOME`, `ANDROID_SDK_ROOT`, `%LOCALAPPDATA%\Android\Sdk`),
   lists the AVDs and starts the first one (or `-Avd <name>`), reuses a running emulator, waits for
   `sys.boot_completed=1`, installs the APK if `--apk` is given (or explains EAS download), runs
   `pnpm device:prepare -Emulator -NoStart`, starts Metro on `127.0.0.1:8082` in the background,
   sets the mock location with `adb emu geo fix <lng> <lat>`, and launches the development client.
   Metro logs are at `%TEMP%\roadhelp-metro.out.log` / `.err.log`.
3. In the app, answer the offer: accept the reference or send a proposal (or set `--slow` first, see
   below). Within a few seconds (`--delay-seconds`, default 3) the script's test customer selects
   the cheapest active proposal through the real customer API. Without `--auto-select`, open the
   customer PWA at `http://localhost:5173` and log in as `+213555000001` (code:
   `pnpm device:otp +213555000001`).

For the destination leg after the job is selected:

```powershell
pnpm emulator:drive --speed 30
```

`emulator:drive` moves to the scenario pickup, dwells 12 s so the app auto-arrives (`EN_ROUTE ->
ARRIVED`), waits for `LOADING` (tap the load button; `--no-wait-loading` skips), then interpolates the
mock GPS along the real OSRM route pickup -> destination at the chosen speed and emits
`adb emu geo fix` once per second. Use `--dwell`, `--speed`, `--interval-ms`, `--request <uuid>` or
`--no-wait-loading` as needed. Manual movement:

```powershell
pnpm emulator:move --lat 36.1905 --lng 5.4105
```

Manual, slow testing (no database edits by hand):

```powershell
pnpm device:scenario --lat 36.19 --lng 5.41 --slow --slow-seconds 600 --slow-minutes 15
```

`--slow` (development only, refused when `NODE_ENV` is not `development`) renews only that request's
offer and active proposal expiry timers while the watcher runs; the stack defaults in `.env` and the
containers stay at 60 s. `--auto-select` is also development-only and refused in production.

### 6.2 Real phone flow (Windows, same Wi-Fi)

One-time: install the development APK on the phone, allow the firewall rule printed by
`pnpm device:prepare` in an elevated PowerShell, and make the Wi-Fi network Private.

```powershell
pnpm stack:rebuild
pnpm device:prepare
pnpm device:scenario --lat <your-lat> --lng <your-lng> --auto-select
```

1. `pnpm device:prepare` checks the same freshness rule as `stack:rebuild` (api, worker,
   web-customer and web-admin), exposes the API/tiles on the LAN through
   `compose/docker-compose.lan.yml`, writes `apps/mobile-provider/.env.local`, prints firewall status
   for 4000/8082/8083/8081, and shows the Metro QR code.
2. Scan the QR inside the installed RoadHelp development build (not Expo Go). Sign in as
   `+213555000101` using `pnpm device:otp +213555000101` from a second terminal.
3. In another terminal run the scenario (exact same flags as the emulator; use `--slow` if you want
   to tap manually). The provider answers the offer on the phone; `--auto-select` selects the
   cheapest proposal after a few seconds. The customer PWA is at `http://localhost:5173`, login
   `+213555000001`.
4. When done: `pnpm device:cleanup` restores providers/coverage and the base compose binding, then
   stop Metro with Ctrl+C and delete the firewall rule if you no longer need it.

### 6.3 Evidence from the 2026-12-18 run

- Root cause of the Infra error: `docker compose --env-file .env -f compose/docker-compose.yml
config -q` failed with `env file <repository>\compose\.env not found` (the path was absolute and machine-specific);
  `docker compose --project-directory <root> -f <root>/compose/docker-compose.yml --env-file
<root>/.env config -q` exited 0. `stack:rebuild` and `common.ps1` always pass both.
- `pnpm db:migrate` from PowerShell: before the fix `db: DATABASE_URL is not set`; after loading the
  root `.env` it prints `No migrations to run! / no pending migrations` and exits 0.
- `pnpm stack:rebuild`: all four containers healthy; `/v1/health/ready -> 200
{"status":"ready",...}`; effective timers `PROPOSAL_TTL_SECONDS=60 OFFER_TIMEOUT_SECONDS=60
MAX_DISPATCH_ROUNDS=5 OFFER_BATCH_SIZE=5` on both api and worker; latest SQL rows show 60 s TTL;
  the worker's stale image (old dist without the proposal expiry query) was replaced by the
  host-mounted dist and the expiry sweep logs `expired ... proposal(s) and ... offer(s)`.
- `pnpm device:scenario --auto-select`: provider answered through the real API with 2 084 DZD; the
  test customer selected the cheapest proposal and the request moved to `ACCEPTED`.
- `pnpm device:scenario --slow --slow-seconds 300`: offer timer remained ~177 s and the active
  proposal was renewed to ~294 s while the watcher ran.
- `pnpm emulator:start` on AVD `roadhelp_google`: reused `emulator-5554`, boot completed, found the
  development APK installed, `pnpm device:prepare -Emulator -NoStart` passed the shared freshness
  check, Metro answered on 127.0.0.1:8082, mock location set to 36.19,5.41, and
  `dz.roadhelp.provider/.MainActivity` became the resumed activity. `pnpm emulator:move` reported
  the new location; `pnpm emulator:drive --speed 160 --dwell 0 --no-wait-loading` emitted 51 OSRM
  samples over 2 181 m and finished at the destination.

### 6.4 Troubleshooting

| Symptom                                                                    | Likely cause                                                                          | Fix                                                                                                                                                                                                                                      |
| -------------------------------------------------------------------------- | ------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `env file ...\compose\.env not found`                                      | Relative `--env-file .env` is resolved against `compose/`                             | Use `pnpm stack:rebuild` (passes `--project-directory <root>` + absolute `--env-file`), or add `--project-directory "$PWD"` with an absolute env path.                                                                                   |
| `DATABASE_URL is not set` from PowerShell                                  | Host shell never loaded `.env`                                                        | Run `pnpm db:migrate` (the CLI now loads the root `.env` without overriding existing variables).                                                                                                                                         |
| `device:prepare`/`device:scenario` says the stack is stale                 | A container was created before the last commit touching its paths                     | Run `pnpm stack:rebuild`; `node scripts/device/staleness.mjs --all` shows every container's creation time and verdict.                                                                                                                   |
| `roadhelp-web-customer`/`web-admin` serves an old UI                       | Old image/bundle left in place                                                        | Run `pnpm stack:rebuild`; all four apps now bind-mount host `dist/` and are recreated.                                                                                                                                                   |
| Docker build fails with `ETIMEDOUT` to `registry.npmjs.org`                | This machine's Docker build network cannot reach the npm registry                     | Do not pass `--build`; `stack:rebuild` serves host builds via bind mounts; `pnpm verify:full` runs host builds/tests.                                                                                                                    |
| Worker log repeats `current transaction is aborted` or offers never expire | Worker container runs an older image/dist without the current proposal expiry code    | Run `pnpm stack:rebuild` and confirm `docker logs roadhelp-worker` logs `expired ... proposal(s) and ... offer(s)`.                                                                                                                      |
| `Android SDK not found`                                                    | SDK not in `ANDROID_HOME`/`ANDROID_SDK_ROOT`/`%LOCALAPPDATA%\Android\Sdk`             | Install Android Studio (or platform-tools + emulator) or set `ANDROID_HOME`.                                                                                                                                                             |
| `No Android Virtual Devices exist`                                         | No AVD created                                                                        | Create one in Device Manager/`avdmanager` (use a Google APIs x86_64 image, e.g. `roadhelp_google`).                                                                                                                                      |
| Emulator window opens but `sys.boot_completed` never becomes 1             | Hardware acceleration/WHPX disabled                                                   | Run `emulator\emulator.exe -accel-check`; enable virtualization/WHPX in Windows features/BIOS.                                                                                                                                           |
| `The development APK is not installed`                                     | APK not installed or `--apk` not passed                                               | Fetch last EAS build (`eas-cli build:list ... --json`, `artifacts.buildUrl`) and rerun with `--apk <file>`; or build locally with `pnpm device:build` and pass `apps/mobile-provider/android/app/build/outputs/apk/debug/app-debug.apk`. |
| Metro did not answer within 180 s                                          | Port 8082 in use, or Metro crawl error                                                | Check `%TEMP%\roadhelp-metro.out.log` / `.err.log`; stop the other process on 8082; run `pnpm device:doctor` for unreadable `node_modules`.                                                                                              |
| `No offer for the provider after 30s`                                      | Provider already holds an accepted job, or worker is down, or others took coordinates | Finish/cancel the held job, run `pnpm stack:rebuild`, verify coordinates inside 35.39–36.88 / 3.73–6.36; `pnpm device:cleanup` then retry.                                                                                               |
| `Auto-select timed out`                                                    | Provider did not answer before the 60 s offer expired                                 | Answer in the app within the countdown, or run the scenario with `--slow` (e.g. `--slow --slow-minutes 15`) and answer at leisure.                                                                                                       |
| `emulator:drive` says the request has no destination                       | Last scenario was for a non-tow service                                               | Use the seeded `TOW_TO_DESTINATION` provider (`+213555000101`) or pass `--request` for a tow request.                                                                                                                                    |
| `emulator:drive` stopped before moving                                     | The job has not reached `LOADING` (or already `DONE`/`CANCELLED`)                     | Tap the load button in the app within 180 s, or pass `--no-wait-loading`; start a fresh scenario if already done.                                                                                                                        |
| OSRM route fetch fails                                                     | OSRM container/graph missing                                                          | `docker compose --project-directory . -f compose/docker-compose.yml --env-file .env --profile maps up -d osrm` and `pnpm maps:osrm` if the graph is missing.                                                                             |
| Customer PWA login has no code / rate-limited                              | OTP limit is 3 per number per 15 minutes (correct behaviour)                          | Use `pnpm device:otp +213555000001`; the scenario itself uses a minted dev session and never consumes OTP.                                                                                                                               |
| Phone cannot reach API or Metro                                            | Firewall, Public Wi-Fi profile, or IP changed                                         | Run the elevated `New-NetFirewallRule` command from `device:prepare`; set Wi-Fi to Private; rerun `pnpm device:prepare`.                                                                                                                 |
| QR opens Expo Go or fails                                                  | Development build not installed/scanned from inside the app                           | Install the RoadHelp development APK; scan from the installed app, not Expo Go.                                                                                                                                                          |
