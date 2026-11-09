/**
 * The database CLI.
 *
 *   pnpm db:migrate          apply every pending migration
 *   pnpm db:migrate:down     roll back the most recent migration
 *   pnpm db:reset            drop everything, recreate, migrate, seed
 *   pnpm db:verify           apply, roll all back, apply again (the Phase 1 acceptance proof)
 *   pnpm db:status           what has run and what is pending
 *
 * It reads `DATABASE_URL` from the environment and refuses to run without it, so a misconfigured
 * deployment cannot silently migrate the wrong database.
 */

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";

const HERE = dirname(fileURLToPath(import.meta.url));

type Command = "migrate" | "down" | "verify" | "status" | "reset" | "seed";

function log(message: string): void {
  process.stdout.write(`${message}\n`);
}

function warn(message: string): void {
  process.stderr.write(`${message}\n`);
}

function databaseUrl(): string {
  const url = process.env["DATABASE_URL"];
  if (url === undefined || url.length === 0) {
    throw new Error(
      "DATABASE_URL is not set. Refusing to guess which database to migrate (docs/ADR/0008).",
    );
  }
  return url;
}

/** True when the database exists and is reachable. */
async function canConnect(url: string): Promise<boolean> {
  const client = new pg.Client({ connectionString: url });
  try {
    await client.connect();
    await client.query("SELECT 1");
    return true;
  } catch {
    return false;
  } finally {
    await client.end().catch(() => undefined);
  }
}

async function migrateUp(url: string): Promise<void> {
  const { runner } = await import("node-pg-migrate");
  const applied = await runner({
    databaseUrl: url,
    dir: join(HERE, "migrations"),
    direction: "up",
    migrationsTable: "pgmigrations",
    log: (line) => log(`  ${String(line)}`),
  });
  if (applied.length === 0) log("  no pending migrations");
}

async function migrateDown(url: string): Promise<void> {
  const { runner } = await import("node-pg-migrate");
  const rolled = await runner({
    databaseUrl: url,
    dir: join(HERE, "migrations"),
    direction: "down",
    count: 1,
    migrationsTable: "pgmigrations",
    log: (line) => log(`  ${String(line)}`),
  });
  if (rolled.length === 0) log("  nothing to roll back");
}

async function migrateDownAll(url: string): Promise<void> {
  const { runner } = await import("node-pg-migrate");
  const rolled = await runner({
    databaseUrl: url,
    dir: join(HERE, "migrations"),
    direction: "down",
    count: Number.POSITIVE_INFINITY,
    migrationsTable: "pgmigrations",
    log: (line) => log(`  ${String(line)}`),
  });
  if (rolled.length === 0) log("  nothing to roll back");
}

async function main(): Promise<void> {
  const command = (process.argv[2] ?? "status") as Command;
  const url = databaseUrl();

  if (!(await canConnect(url))) {
    throw new Error(`cannot reach the database at ${redact(url)}. Is Docker up (pnpm infra:up)?`);
  }

  log(`db ${command} against ${redact(url)}`);

  switch (command) {
    case "migrate":
      await migrateUp(url);
      break;
    case "down":
      await migrateDown(url);
      break;
    case "verify":
      await verifyReversible(url);
      break;
    case "reset":
      await resetDatabase(url);
      break;
    case "status":
      await showStatus(url);
      break;
    case "seed":
      await runSeed(url);
      break;
    default:
      throw new Error(
        `unknown command "${command}"; expected migrate, down, verify, status, reset, seed`,
      );
  }
}

async function verifyReversible(url: string): Promise<void> {
  const { verifyReversible: verify } = await import("./migration-runner.js");
  const report = await verify(url, join(HERE, "migrations"));
  log(`  applied:    ${String(report.applied.length)} migrations`);
  log(`  rolled back:${String(report.rolledBack.length)} migrations`);
  log(`  re-applied: ${String(report.reapplied.length)} migrations`);
  log(`  PASS: all ${String(report.applied.length)} migrations apply and roll back cleanly`);
  for (const migration of report.applied)
    log(`    ${migration.name} (sha256 ${migration.sha256.slice(0, 12)}…)`);
}

async function showStatus(url: string): Promise<void> {
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  try {
    const exists = await client.query("SELECT to_regclass('pgmigrations') IS NOT NULL AS present");
    if (exists.rows[0]?.["present"] !== true) {
      log("  the migrations table does not exist yet; run 'pnpm db:migrate' first");
      return;
    }
    const run = await client.query("SELECT name, run_on FROM pgmigrations ORDER BY id DESC");
    log(`  ${String(run.rowCount)} migration(s) applied, most recent first:`);
    for (const row of run.rows)
      log(`    ${String(row["name"])}  (${new Date(String(row["run_on"])).toISOString()})`);
  } finally {
    await client.end().catch(() => undefined);
  }
}

async function resetDatabase(url: string): Promise<void> {
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  try {
    log("  dropping every table, view, function, type and extension in the public schema");
    await client.query(`
      DROP SCHEMA public CASCADE;
      CREATE SCHEMA public;
      GRANT ALL ON SCHEMA public TO current_user;
    `);
  } finally {
    await client.end().catch(() => undefined);
  }
  await migrateUp(url);
}

async function runSeed(url: string): Promise<void> {
  // The seed module is Phase 1's last piece; until it exists this fails loudly rather than reporting
  // an empty database as seeded (AGENTS.md §2.2).
  const seed = await import("./seed.js");
  await seed.runSeed(url);
}

/** Remove credentials from a connection string before printing it. */
function redact(url: string): string {
  try {
    const parsed = new URL(url);
    if (parsed.password.length > 0) parsed.password = "***";
    return parsed.toString();
  } catch {
    return "<unparseable url>";
  }
}

/** The seed script, loaded lazily so `db:status` works before it exists. */
export { databaseUrl, redact };

void main().catch((error: unknown) => {
  warn(`db: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
});
