/**
 * Shared helpers for the admin e2e suite: real OTP login, and fixtures written with plain SQL.
 *
 * WHY SQL FOR FIXTURES: the queue needs a PENDING provider whose documents are waiting for review,
 * and the suspension test needs an open offer. Those are STATES, not actions a customer or provider
 * route can produce on demand, and the admin routes under test are the ones that must change them.
 * Creating the state directly is the same thing the integration fixtures do; driving it through the
 * API would be testing another feature.
 */

import { execFileSync } from "node:child_process";
import { expect, type APIRequestContext, type Page } from "@playwright/test";

export const API = "http://127.0.0.1:4000/v1";

/** The seeded administrator (apps/api/src/db/seed.ts). */
export const SEEDED_ADMIN_PHONE = "+213555000002";

/** A staff account the RBAC test uses; created once by `ensureModerator`. */
export const MODERATOR_PHONE = "+213555999001";

interface AuthSession {
  readonly accessToken: string;
  readonly refreshToken: string;
  readonly role: string;
}

function psql(sql: string): string {
  return execFileSync(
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
}

/**
 * The value of an `INSERT ... RETURNING id`.
 *
 * `psql -t -A` prints the returned row AND the command tag on a following line ("INSERT 0 1"); a
 * helper that returned the whole output inserted `uuid` + the tag as an id. The first line is the
 * value; the tag is never data.
 */
function psqlId(sql: string): string {
  const [first = ""] = psql(sql).split("\n");
  return first.trim();
}

/**
 * Retire fixtures left by earlier runs before this suite seeds its own.
 *
 * The verification queue is a capped list (50, oldest first). A suite that adds a PENDING or
 * VERIFIED provider on every run eventually pushes its own new fixture past that cap, and then
 * fails for a reason that is not the screen's. These rows are test fixtures, never real accounts;
 * retiring them (rather than deleting them) keeps the audit trail and avoids cascading through the
 * append-only request history.
 */
export function retireStaleE2eProviders(): void {
  psql(
    `UPDATE providers
        SET status = 'SUSPENDED', is_online = false
      WHERE legal_name LIKE 'E2E %'
        AND status IN ('PENDING', 'VERIFIED')`,
  );
}

/** Clear the dev rate-limit buckets the suite would otherwise spend (the suite shares one IP). */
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
    // No stack: the request that follows fails loudly enough.
  }
}

/** The newest OTP code for a phone, out of the API container's console channel. */
function otpFromLogs(phone: string): string {
  const log = execFileSync("docker", ["logs", "--tail", "5000", "roadhelp-api"], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
  });
  const lines = log.split("\n").filter((line) => line.includes(phone) && line.includes("code for"));
  const last = lines.at(-1);
  const match = last === undefined ? null : /code for \S+ via \S+: (\d{6})/.exec(last);
  if (match === null) throw new Error(`no OTP code for ${phone} in the API log`);
  return match[1] ?? "";
}

export async function loginWithPhone(
  request: APIRequestContext,
  phone: string,
): Promise<AuthSession> {
  await request.post(`${API}/auth/otp/request`, { data: { phone } });
  const code = otpFromLogs(phone);
  const response = await request.post(`${API}/auth/otp/verify`, {
    data: { phone, code, deviceName: "admin-e2e" },
  });
  if (!response.ok()) {
    throw new Error(`OTP verify for ${phone} failed: ${String(response.status())}`);
  }
  const body = (await response.json()) as {
    accessToken?: unknown;
    refreshToken?: unknown;
    user?: { role?: unknown };
  };
  if (typeof body.accessToken !== "string" || typeof body.refreshToken !== "string") {
    throw new Error("the OTP verify response carried no token pair");
  }
  return {
    accessToken: body.accessToken,
    refreshToken: body.refreshToken,
    role: typeof body.user?.role === "string" ? body.user.role : "unknown",
  };
}

/** Sign the browser in through the REAL UI: phone, code from the API's console channel. */
export async function signInViaUi(page: Page, phone: string): Promise<void> {
  resetBudgets();
  await page.goto("/");
  await page.getByLabel("Numéro de téléphone").fill(phone);
  await page.getByRole("button", { name: "Envoyer le code" }).click();
  await expect(page.getByLabel("Code de vérification")).toBeVisible();
  const code = otpFromLogs(phone);
  await page.getByLabel("Code de vérification").fill(code);
  await page.getByRole("button", { name: "Vérifier" }).click();
  await expect(page.getByRole("heading", { name: "File de vérification" })).toBeVisible();
}

/** Create the moderator account idempotently (role-only change; no provider row). */
export function ensureModerator(): void {
  psql(
    `INSERT INTO users (id, phone_e164, role, status, locale, consent_given_at, consent_version)
     VALUES (gen_random_uuid(), '${MODERATOR_PHONE}', 'MODERATOR', 'ACTIVE', 'fr', now(), 'e2e')
     ON CONFLICT (phone_e164) DO UPDATE SET role = 'MODERATOR'`,
  );
}

/** Every required, active requirement for a tow truck, by id. */
function requiredRequirementIds(): string[] {
  const out = psql(
    `SELECT id FROM document_requirements
      WHERE is_active AND is_required
        AND (applies_to_provider_class IS NULL OR applies_to_provider_class = 'TOW_TRUCK')
      ORDER BY id`,
  );
  return out.length === 0 ? [] : out.split("\n").map((line) => line.trim());
}

export interface PendingProvider {
  readonly providerId: string;
  readonly legalName: string;
  readonly phone: string;
}

/**
 * A PENDING provider whose required documents are submitted and waiting for review.
 *
 * The documents are PENDING, with a future expiry where the requirement asks for one: the operator's
 * job in the test is to approve them, and the state must be one a real submission can produce.
 */
export function seedPendingProvider(label: string): PendingProvider {
  const suffix = String(Date.now()).slice(-6);
  const phone = `+213999${suffix}`;
  const legalName = `E2E ${label} ${suffix}`;
  const userId = psqlId(
    `INSERT INTO users (id, phone_e164, role, status, locale, consent_given_at, consent_version)
     VALUES (gen_random_uuid(), '${phone}', 'PROVIDER', 'ACTIVE', 'fr', now(), 'e2e')
     RETURNING id`,
  );
  const providerId = psqlId(
    `INSERT INTO providers (id, user_id, provider_class, legal_name, status, accepted_terms_at)
     VALUES (gen_random_uuid(), '${userId}', 'TOW_TRUCK', '${legalName}', 'PENDING', now())
     RETURNING id`,
  );
  for (const requirementId of requiredRequirementIds()) {
    psql(
      `INSERT INTO provider_documents
         (provider_id, requirement_id, storage_key, status, expires_at)
       VALUES ('${providerId}', '${requirementId}', 'e2e/${providerId}/${requirementId}.pdf',
               'PENDING', now() + interval '1 year')`,
    );
  }
  return { providerId, legalName, phone };
}

export interface SuspensionScenario {
  readonly providerId: string;
  readonly legalName: string;
}

/**
 * A VERIFIED, online provider holding one OPEN offer — the state a suspension must clean up.
 *
 * The request is in SEARCHING with an OFFERED row: offers can be open while the request itself has
 * not moved to OFFERED (the dispatch engine writes the offer, then the route transitions), and the
 * admin cancellation is about the OFFER, which is what the assertion reads.
 */
export function seedProviderWithOpenOffer(label: string): SuspensionScenario {
  const suffix = String(Date.now()).slice(-6);
  const phone = `+2139998${suffix.slice(-5)}`;
  const legalName = `E2E ${label} ${suffix}`;
  const userId = psqlId(
    `INSERT INTO users (id, phone_e164, role, status, locale, consent_given_at, consent_version)
     VALUES (gen_random_uuid(), '${phone}', 'PROVIDER', 'ACTIVE', 'fr', now(), 'e2e')
     RETURNING id`,
  );
  const providerId = psqlId(
    `INSERT INTO providers
       (id, user_id, provider_class, legal_name, status, accepted_terms_at, is_online,
        last_position, last_position_at)
     VALUES (gen_random_uuid(), '${userId}', 'TOW_TRUCK', '${legalName}', 'VERIFIED', now(), true,
             ST_SetSRID(ST_MakePoint(5.41, 36.19), 4326)::geography, now())
     RETURNING id`,
  );
  const customerId = psqlId(
    `INSERT INTO users (id, phone_e164, role, status, locale, consent_given_at, consent_version)
     VALUES (gen_random_uuid(), '+2139997${suffix.slice(-5)}', 'CUSTOMER', 'ACTIVE', 'ar', now(), 'e2e')
     RETURNING id`,
  );
  const requestId = psqlId(
    `INSERT INTO service_requests
       (id, request_key, customer_id, problem_type, vehicle_class, pickup, pickup_manual,
        distance_m, duration_s, status, price_snapshot, tariff_version_id)
     VALUES (gen_random_uuid(), gen_random_uuid(), '${customerId}', 'FLAT_TYRE', 'CITADINE',
             ST_SetSRID(ST_MakePoint(5.41, 36.19), 4326)::geography, true, 1000, 300, 'DRAFT',
             '{"totalMinor":4500,"currency":"DZD","distanceMeters":1000,"capApplied":false}'::jsonb,
             '00000000-0000-4000-8000-000000000001'::uuid)
     RETURNING id`,
  );
  for (const status of ["PENDING_PRICING", "AWAITING_CONFIRMATION", "SEARCHING"]) {
    psql(`UPDATE service_requests SET status = '${status}' WHERE id = '${requestId}'`);
  }
  psql(
    `INSERT INTO offers (request_id, provider_id, rank, status, expires_at)
     VALUES ('${requestId}', '${providerId}', 1, 'OFFERED', now() + interval '5 minutes')`,
  );
  return { providerId, legalName };
}

/** A DONE request with a customer's report, for the dispute screen. */
export function seedDisputedRequest(): { requestId: string; report: string } {
  const suffix = String(Date.now()).slice(-6);
  const customerId = psqlId(
    `INSERT INTO users (id, phone_e164, role, status, locale, consent_given_at, consent_version)
     VALUES (gen_random_uuid(), '+2139996${suffix.slice(-5)}', 'CUSTOMER', 'ACTIVE', 'ar', now(), 'e2e')
     RETURNING id`,
  );
  const requestId = psqlId(
    `INSERT INTO service_requests
       (id, request_key, customer_id, problem_type, vehicle_class, pickup, pickup_manual,
        distance_m, duration_s, status, price_snapshot, tariff_version_id)
     VALUES (gen_random_uuid(), gen_random_uuid(), '${customerId}', 'FLAT_TYRE', 'CITADINE',
             ST_SetSRID(ST_MakePoint(5.41, 36.19), 4326)::geography, true, 1000, 300, 'DRAFT',
             '{"totalMinor":4500,"currency":"DZD","distanceMeters":1000,"capApplied":false}'::jsonb,
             '00000000-0000-4000-8000-000000000001'::uuid)
     RETURNING id`,
  );
  for (const status of [
    "PENDING_PRICING",
    "AWAITING_CONFIRMATION",
    "SEARCHING",
    "OFFERED",
    "ACCEPTED",
    "EN_ROUTE",
    "ARRIVED",
    "IN_PROGRESS",
    "DONE",
  ]) {
    psql(`UPDATE service_requests SET status = '${status}' WHERE id = '${requestId}'`);
  }
  const report = `E2E report ${suffix}: the driver never arrived`;
  psql(
    `INSERT INTO request_ratings (request_id, customer_id, stars, report)
     VALUES ('${requestId}', '${customerId}', 2, '${report}')`,
  );
  return { requestId, report };
}

/** The latest offer status for a provider (the suspension assertion). */
export function offersStatusFor(providerId: string): string[] {
  const out = psql(
    `SELECT status FROM offers WHERE provider_id = '${providerId}' ORDER BY created_at`,
  );
  return out.length === 0 ? [] : out.split("\n").map((line) => line.trim());
}

/** The first 8 characters the dashboard prints for a request id. */
export function idPrefix(id: string): string {
  return id.slice(0, 8);
}
