/**
 * DEV-ONLY: mint a refresh token for a seeded account, without sending an OTP.
 *
 * WHY THIS EXISTS: `pnpm device:scenario` used to request a fresh customer code on every run. The OTP
 * rate limit (3 requests / 15 minutes per number, docs/API-DESIGN.md §2) is correct behaviour and must
 * not be weakened, so a second scenario run inside the window cannot get a code at all — and reading
 * the last logged code finds the previous, already-consumed one. This script removes the scenario's
 * dependence on a fresh OTP while leaving the OTP flow exactly as it is.
 *
 * THE THREE PROPERTIES THAT MAKE IT SAFE:
 *
 *  1. It is NOT an HTTP route. Nothing imports it; there is no controller, no module provider and no
 *     path that reaches it over the network. It is a standalone program run inside the API container:
 *       docker exec roadhelp-api node apps/api/dist/dev/mint-session.js +213555000101
 *  2. It REFUSES to run when NODE_ENV=production. The development compose stack sets
 *     NODE_ENV=development; a production container would exit non-zero before touching the database.
 *  3. It writes the same row the real login writes — a hashed refresh token in a new family — and
 *     prints the PLAINTEXT token to stdout only. Nothing is committed: the caller stores it in a
 *     gitignored file (apps/mobile-provider/.device-session.json) and exchanges it through the real
 *     /auth/refresh route, which rotates it on every use.
 *
 * The token's TTL comes from the same environment variable the API uses, so this cannot outlive a
 * normal session.
 */

import { createHash, randomBytes, randomUUID } from "node:crypto";
// `pg` is CommonJS: a named ESM import throws at runtime under Node 22 ("Named export 'Client' not
// found"). The API's other modules import the default too (app.module.ts).
import pg from "pg";
import { normalizeAlgerianPhone } from "@roadhelp/shared";

const { Client } = pg;

function fail(message: string): never {
  process.stderr.write(`${message}\n`);
  process.exit(2);
}

async function main(): Promise<void> {
  if (process.env["NODE_ENV"] === "production") {
    fail(
      "refusing to mint a development session: NODE_ENV=production. This script exists only for the " +
        "local development stack.",
    );
  }

  const phone = process.argv[2];
  if (phone === undefined || phone.trim().length === 0) {
    fail("usage: node apps/api/dist/dev/mint-session.js +213555000001");
  }
  const normalized = normalizeAlgerianPhone(phone);
  if (normalized === null) {
    fail(`"${phone}" is not a valid Algerian phone number.`);
  }

  const connectionString = process.env["DATABASE_URL"];
  if (connectionString === undefined || connectionString.length === 0) {
    fail(
      "DATABASE_URL is not set; run this inside the api container (docker exec roadhelp-api ...).",
    );
  }

  const ttlDays = Number(process.env["REFRESH_TOKEN_TTL_DAYS"] ?? "30");
  if (!Number.isFinite(ttlDays) || ttlDays <= 0) {
    fail(
      `REFRESH_TOKEN_TTL_DAYS is not a positive number: ${String(process.env["REFRESH_TOKEN_TTL_DAYS"])}`,
    );
  }

  const client = new Client({ connectionString });
  await client.connect();
  try {
    const user = await client.query<{ id: string; status: string }>(
      "SELECT id, status FROM users WHERE phone_e164 = $1 LIMIT 1",
      [normalized],
    );
    const row = user.rows[0];
    if (row === undefined) {
      fail(`no account for ${normalized}. Run 'pnpm seed' first.`);
    }
    if (row.status !== "ACTIVE") {
      fail(`account ${normalized} is ${row.status}, not ACTIVE; a session would not work.`);
    }

    const refreshToken = randomBytes(32).toString("base64url");
    const tokenHash = createHash("sha256").update(refreshToken, "utf8").digest("hex");
    const expiresAt = new Date(Date.now() + ttlDays * 86_400_000);

    await client.query(
      `INSERT INTO refresh_tokens (user_id, token_hash, family_id, expires_at)
       VALUES ($1, $2, $3, $4)`,
      [row.id, tokenHash, randomUUID(), expiresAt.toISOString()],
    );

    // stdout is the interface: the caller reads JSON. The token is never logged by the API process.
    process.stdout.write(
      `${JSON.stringify({
        phone: normalized,
        userId: row.id,
        refreshToken,
        expiresAt: expiresAt.toISOString(),
      })}\n`,
    );
  } finally {
    await client.end();
  }
}

void main().catch((error: unknown) => {
  fail(error instanceof Error ? error.message : String(error));
});
