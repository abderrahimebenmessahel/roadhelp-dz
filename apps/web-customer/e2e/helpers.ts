/**
 * Shared e2e helpers.
 *
 * The API authenticates with a phone + a one-time code, and in this stack the code is printed to the
 * API's stdout (`OTP_DELIVERER=console`). So a test logs in by asking for a code, reading it out of
 * `docker logs`, and exchanging it — which is the real flow a driver performs, not a bypass.
 *
 * TWO THINGS THIS FILE DELIBERATELY DOES, both about the stack it runs against:
 *
 *  1. It logs in ONCE per run and reuses the token. Every OTP request consumes the per-IP budget
 *     (`OTP_MAX_PER_IP_PER_HOUR`, default 20/h) that exists to stop an SMS bomb (docs/SECURITY.md
 *     §3-D), and a suite that logs in per test would spend a production anti-abuse budget on a test
 *     run — and then get locked out of its own stack for an hour.
 *  2. It clears the `otp:ip:*` counters first, because the whole suite shares ONE egress IP (the
 *     host's) and therefore one bucket. Resetting a dev bucket is honest; disabling the limiter
 *     would not be, and neither is quietly failing when it is exhausted.
 *
 * It also reads a real eligible provider out of the database, so the test drives the SAME pair
 * dispatch would actually match — a request placed next to a provider who serves that problem and
 * that vehicle class — rather than hoping a random pin happens to be near someone.
 */

import { execFileSync } from "node:child_process";
import type { APIRequestContext, Page } from "@playwright/test";

export const API = "http://127.0.0.1:4000/v1";

/**
 * A phone number that is not in the seed data, so each run is independent.
 *
 * Algerian numbers are `+213` plus nine digits (`normalizeAlgerianPhone` rejects anything else, so
 * a number with eleven digits gets a 400 and no code — which reads as "the API never sent one").
 */
export function freshPhone(): string {
  const suffix = String(Math.floor(Math.random() * 90_000) + 10_000);
  return `+2135554${suffix}`;
}

/** Read the newest OTP code for a phone out of the API container's log. */
function otpFromLogs(phone: string): string {
  // A generous window: the container's log is long-lived, and a `--tail 200` that has already
  // scrolled past the code is indistinguishable from "the API never sent one". 5000 lines is a real
  // cost in a long-lived container, so the tail is capped and the read is a single pass.
  //
  // `stdio` matters as much as the tail: `docker logs` writes the container's STDERR to its own
  // stderr, which `execFileSync` inherits — so without the ignore, every API error the container has
  // ever logged is dumped into the suite's output, and a stack trace from an hour ago looks exactly
  // like a failure now. The console-delivered OTP code is stdout, which is captured and returned.
  const log = execFileSync("docker", ["logs", "--tail", "5000", "roadhelp-api"], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
  });
  const lines = log.split("\n").filter((line) => line.includes(phone) && line.includes("code for"));
  const last = lines[lines.length - 1];
  const match = last === undefined ? undefined : /code for \S+ via \S+: (\d{6})/.exec(last);
  if (match === null || match === undefined) {
    throw new Error(`no OTP code for ${phone} in the API log; is the api container running?`);
  }
  return match[1] ?? "";
}

/** A minted session, as the API hands it over (ADR-0007). */
export interface AuthSession {
  readonly accessToken: string;
  readonly refreshToken: string;
}

/** Ask the API for a code and exchange it, for any phone number. */
export async function loginWithPhone(
  request: APIRequestContext,
  phone: string,
): Promise<AuthSession> {
  await request.post(`${API}/auth/otp/request`, { data: { phone } });
  const code = otpFromLogs(phone);
  const response = await request.post(`${API}/auth/otp/verify`, {
    data: { phone, code, deviceName: "e2e" },
  });
  if (!response.ok()) {
    throw new Error(`OTP verify failed: ${String(response.status())} ${await response.text()}`);
  }
  const body = (await response.json()) as { accessToken?: unknown; refreshToken?: unknown };
  if (typeof body.accessToken !== "string" || typeof body.refreshToken !== "string") {
    throw new Error("the OTP verify response carried no token pair");
  }
  return { accessToken: body.accessToken, refreshToken: body.refreshToken };
}

/**
 * A customer login for ONE test.
 *
 * NOT cached across tests, deliberately. The refresh token rotates on every use (ADR-0007): the
 * moment the first page boots it exchanges the token it was handed, and that value is dead. A second
 * test that reused the same cached pair would present a rotated-away token and be signed out — which
 * is the rotation working, not a flaky login. A fresh phone per test costs one OTP request, and the
 * budgets below are cleared first because the suite shares one egress IP.
 */
export async function login(request: APIRequestContext): Promise<AuthSession> {
  resetBudgets();
  cancelStaleE2eRequests();
  return loginWithPhone(request, freshPhone());
}

/**
 * Cancel requests an earlier test (or an earlier run) left open.
 *
 * Every test signs in with a fresh `+2135554` number, so its requests are recognisable without
 * touching a real account. Left open they keep the dispatch worker running offers and expiries
 * forever — one gate run adds dozens — which slows the whole stack and eventually makes unrelated
 * tests time out. Direct SQL is deliberate: there is no admin route for "cancel test litter", and
 * the state machine still enforces every transition (each open status may go to CANCELLED). The
 * matching offers are cancelled first, so no provider stays held by a request that is gone.
 */
export function cancelStaleE2eRequests(): void {
  const query = (sql: string): string =>
    execFileSync(
      "docker",
      [
        "exec",
        "roadhelp-postgres",
        "psql",
        "-U",
        "roadhelp",
        "-d",
        "roadhelp",
        "-t",
        "-A",
        "-c",
        sql,
      ],
      { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] },
    ).trim();

  query(
    "WITH stale AS (" +
      " SELECT r.id FROM service_requests r JOIN users u ON u.id = r.customer_id" +
      " WHERE u.phone_e164 LIKE '+2135554%'" +
      " AND r.status NOT IN ('DONE','CANCELLED','RESOLVED','DISPUTED'))" +
      " UPDATE offers SET status = 'CANCELLED'" +
      " WHERE status IN ('OFFERED','ACCEPTED') AND request_id IN (SELECT id FROM stale);",
  );
  query(
    "UPDATE service_requests r SET status = 'CANCELLED'" +
      " WHERE r.customer_id IN (SELECT id FROM users WHERE phone_e164 LIKE '+2135554%')" +
      " AND r.status NOT IN ('DONE','CANCELLED','RESOLVED','DISPUTED');",
  );
}

/**
 * Clear the rate-limit buckets the suite consumes, on the dev stack's Redis.
 *
 * Three of them, and each is a REAL anti-abuse control the suite would otherwise exhaust:
 *
 *  - `otp:ip:*` — the suite shares the host's single egress IP, so a login per test spends an
 *    hour's budget in one sitting.
 *  - `otp:number:*` — the suite logs in as the same SEEDED provider account repeatedly, and that
 *    number's own budget is three codes per fifteen minutes. A second run inside the window would
 *    otherwise read a stale code out of the log and fail with "the code is invalid or has expired",
 *    which looks like the API and is the limiter working exactly as designed.
 *  - `dispatch:*` — the dispatch routes are limited per CALLER (ADR: an IP budget would throttle
 *    CGNAT strangers instead of the abusive client), and this suite drives several customers' worth
 *    of flow through the ONE signed-in customer. `POST /v1/requests` allows ten a minute; the suite
 *    makes two per flow test, so a green run of the whole file needs the bucket emptied as it goes.
 *
 * Why this is honest: these are counters on a developer's stack holding nothing but this suite's
 * own traffic. Disabling the limiter would not be honest, and neither is a suite that quietly fails
 * once it has spent a real control's budget.
 */
export function resetBudgets(): void {
  try {
    for (const pattern of ["otp:ip:*", "otp:number:*", "dispatch:*"]) {
      const keys = execFileSync(
        "docker",
        ["exec", "roadhelp-redis", "redis-cli", "--scan", "--pattern", pattern],
        { encoding: "utf8" },
      )
        .split("\n")
        .map((line) => line.trim())
        .filter(Boolean);
      for (const key of keys) {
        execFileSync("docker", ["exec", "roadhelp-redis", "redis-cli", "DEL", key], {
          encoding: "utf8",
        });
      }
    }
  } catch {
    // No container, no Redis, or no Docker: the request that follows will say so loudly enough.
  }
}

/**
 * The phones of providers the suite has tied up: holding a job, or holding an open offer.
 *
 * Read with plain SQL because there is no route that answers "who is busy?" — and the answer is
 * exactly the pair of conditions dispatch refuses to offer past.
 */
export function providersHoldingJobs(): readonly string[] {
  const out = execFileSync(
    "docker",
    [
      "exec",
      "roadhelp-postgres",
      "psql",
      "-U",
      "roadhelp",
      "-d",
      "roadhelp",
      "-t",
      "-A",
      "-c",
      "SELECT DISTINCT u.phone_e164 FROM offers o" +
        " JOIN service_requests r ON r.id = o.request_id" +
        " JOIN providers p ON p.id = o.provider_id JOIN users u ON u.id = p.user_id" +
        " WHERE (o.status = 'OFFERED' AND o.expires_at > now())" +
        " OR (o.status = 'ACCEPTED'" +
        "     AND r.status IN ('ACCEPTED','EN_ROUTE','ARRIVED','LOADING','IN_PROGRESS'))" +
        " ORDER BY 1;",
    ],
    { encoding: "utf8" },
  ).trim();
  if (out.length === 0) return [];
  return out
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
}

/**
 * Free every provider the suite has tied up, through the routes a provider really uses.
 *
 * Two kinds of tie-up, and both come from THIS suite: an OPEN offer dispatch made for a request the
 * suite created but never completed, and a job the suite accepted and then abandoned. Either one
 * makes the provider ineligible for the next dispatch round — which is dispatch's own rule
 * (ADR-0015: a provider can only be in one place), not a test artefact — so a suite that leaves one
 * behind poisons every run after it.
 *
 * Both fixes are REAL routes: `POST /v1/offers/:id/decline` and `POST /v1/providers/me/jobs/:id/status`
 * with CANCELLED, the two things a provider does when they cannot come. Nothing here edits the
 * database, and both paths get exercised by the cleanup itself.
 */
export async function releaseStaleJobs(request: APIRequestContext, phone: string): Promise<number> {
  const session = await loginWithPhone(request, phone);
  const headers = { authorization: `Bearer ${session.accessToken}` };
  const query = (sql: string): string =>
    execFileSync(
      "docker",
      [
        "exec",
        "roadhelp-postgres",
        "psql",
        "-U",
        "roadhelp",
        "-d",
        "roadhelp",
        "-t",
        "-A",
        "-c",
        sql,
      ],
      { encoding: "utf8" },
    ).trim();

  let freed = 0;

  // 1. Open offers: the provider declines them, and is immediately eligible again. Waiting for the
  //    expiry timer would leave each test waiting up to the offer's timeout.
  const openOffers = query(
    "SELECT o.id FROM offers o JOIN providers p ON p.id = o.provider_id" +
      ` JOIN users u ON u.id = p.user_id WHERE u.phone_e164 = '${phone}'` +
      " AND o.status = 'OFFERED' AND o.expires_at > now();",
  )
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
  for (const offerId of openOffers) {
    const declined = await request.post(`${API}/offers/${offerId}/decline`, {
      headers,
      data: { reason: "BUSY" },
    });
    if (declined.ok()) freed += 1;
  }

  // 2. Held jobs: the provider releases them, and the request returns to SEARCHING.
  const heldJobs = query(
    "SELECT r.id FROM offers o JOIN service_requests r ON r.id = o.request_id" +
      " JOIN providers p ON p.id = o.provider_id JOIN users u ON u.id = p.user_id" +
      ` WHERE u.phone_e164 = '${phone}' AND o.status = 'ACCEPTED'` +
      " AND r.status IN ('ACCEPTED','EN_ROUTE','ARRIVED','LOADING','IN_PROGRESS');",
  )
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
  for (const requestId of heldJobs) {
    const released = await request.post(`${API}/providers/me/jobs/${requestId}/status`, {
      headers,
      data: {
        status: "CANCELLED",
        reason: "the previous e2e run stopped before completing this job",
      },
    });
    if (released.ok()) freed += 1;
  }

  return freed;
}

/**
 * Put the session in the page, the way the APP stores it (KL-37).
 *
 * The REFRESH token goes into `sessionStorage` and the ACCESS token goes nowhere: the app keeps the
 * access token in module memory and exchanges the refresh token on boot, which is the production
 * path a reload takes. Writing an access token into `localStorage` — which is what this helper used
 * to do — would be testing a scheme the app deliberately no longer has.
 *
 * The side effect is that every `signIn` exercises the app's own restore path: the page loads with a
 * refresh token, calls `POST /auth/refresh`, and only then has an access token. That is the behaviour
 * a reload mid-request depends on, and it was previously untested.
 */
export async function signIn(page: Page, session: AuthSession): Promise<void> {
  await page.addInitScript((value) => {
    // ONLY when absent. An init script runs before EVERY navigation, and the app rotates the refresh
    // token on boot and stores the new one: overwriting it on the next reload with the original (now
    // consumed) token would sign the page out mid-test. Seeding the first load is the point; the
    // app owns the key afterwards.
    if (window.sessionStorage.getItem("roadhelp.refreshToken") === null) {
      window.sessionStorage.setItem("roadhelp.refreshToken", value);
    }
  }, session.refreshToken);
}

/** The app's body, in the readable text. */
export async function visibleText(page: Page): Promise<string> {
  return (await page.locator("body").innerText()).replace(/\s+/g, " ");
}

export interface EligibleProvider {
  /** The phone the provider's user account signs in with (the seed's deterministic numbers). */
  readonly phone: string;
  readonly lat: number;
  readonly lng: number;
  readonly serviceType: string;
  readonly vehicleClass: string;
}

/**
 * A real, online, VERIFIED provider who can serve this problem and vehicle class, with no open
 * offer and no job in hand — read from the stack's own database with the same filters dispatch
 * applies (packages/dispatch/src/dispatch.service.ts, CANDIDATE_SQL).
 *
 * The point is that the test's provider is one dispatch would actually match. A test that picks an
 * arbitrary pin and an arbitrary provider passes against a stack that would never pair them, which
 * is how a green suite ends up proving nothing. The held-job filter is the one an earlier version of
 * this helper omitted, and a run that crashed between accepting and completing left the provider
 * holding a job the next run could not be offered.
 */
export function eligibleProvider(
  serviceType: string,
  vehicleClass: string,
): EligibleProvider | null {
  // The two filters are literals the test itself chose, but they are still interpolated into SQL
  // text, so they are checked against the shape they must have rather than passed through blind —
  // a stray quote would otherwise produce a confusing psql error instead of a clear test failure.
  for (const value of [serviceType, vehicleClass]) {
    if (!/^[A-Z][A-Z0-9_]*$/.test(value)) {
      throw new Error(`"${value}" is not a service type or vehicle class vocabulary word`);
    }
  }
  const sql = [
    "SELECT u.phone_e164, ST_Y(p.last_position::geometry), ST_X(p.last_position::geometry)",
    "FROM providers p",
    "JOIN users u ON u.id = p.user_id",
    "JOIN provider_capabilities pc ON pc.provider_id = p.id",
    "WHERE p.status = 'VERIFIED' AND p.is_online AND p.last_position IS NOT NULL",
    `AND pc.service_type = '${serviceType}' AND pc.vehicle_class = '${vehicleClass}'`,
    // An offer that has already expired is not open: dispatch's `NOT EXISTS` is joined to the
    // expiry job's flip, and a request that crashed mid-run must not lock its provider out of the
    // next one.
    "AND NOT EXISTS (SELECT 1 FROM offers o WHERE o.provider_id = p.id AND o.status = 'OFFERED' AND o.expires_at > now())",
    // Nor one already driving to, or working on, another job: a provider can only be in one place.
    "AND NOT EXISTS (SELECT 1 FROM offers busy JOIN service_requests held ON held.id = busy.request_id WHERE busy.provider_id = p.id AND busy.status = 'ACCEPTED' AND held.status = ANY(ARRAY['ACCEPTED','EN_ROUTE','ARRIVED','LOADING','IN_PROGRESS']::request_status[]))",
    "ORDER BY p.id LIMIT 1;",
  ].join(" ");
  const out = execFileSync(
    "docker",
    [
      "exec",
      "roadhelp-postgres",
      "psql",
      "-U",
      "roadhelp",
      "-d",
      "roadhelp",
      "-t",
      "-A",
      "-F",
      "|",
      "-c",
      sql,
    ],
    { encoding: "utf8" },
  ).trim();
  if (out.length === 0) return null;
  const [phone, lat, lng] = out.split("|");
  if (phone === undefined || lat === undefined || lng === undefined) return null;
  return {
    phone,
    lat: Number(lat),
    lng: Number(lng),
    serviceType,
    vehicleClass,
  };
}
