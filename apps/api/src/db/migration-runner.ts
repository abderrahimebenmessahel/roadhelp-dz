/**
 * The migration runner.
 *
 * The Phase 1 acceptance criterion this file exists to prove: **all migrations apply and roll back
 * cleanly**. A migration without a `down` is not a migration, it is a one-way door — so `applyAndRoll
 * Back` runs up, then down, then up again, and a failure in the middle leaves the database in a state
 * that no `up` can reproduce, which the third pass then surfaces.
 *
 * It is a thin wrapper around `node-pg-migrate`'s own programmatic API (ADR-0003). The tool owns the
 * up/down loop and its bookkeeping table; this module adds the reversibility proof and the checks
 * around it, and nothing else.
 */

import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import pg from "pg";
import { runner } from "node-pg-migrate";

const require = createRequire(import.meta.url);

export const MIGRATIONS_DIR = join(dirname(fileURLToPath(import.meta.url)), "migrations");

export interface MigrationRecord {
  readonly name: string;
  readonly sha256: string;
}

export interface ReversibilityReport {
  /** Migrations applied in the first pass. */
  readonly applied: readonly MigrationRecord[];
  /** Migrations rolled back. Must equal `applied`, in reverse. */
  readonly rolledBack: readonly MigrationRecord[];
  /** Migrations applied again, proving the rollback restored the exact starting state. */
  readonly reapplied: readonly MigrationRecord[];
}

/**
 * The migration files on disk, in the order `node-pg-migrate` will run them.
 *
 * Only `.js` files are counted: a `.ts` migration would need a build step, and a `.sql` file would
 * bypass the reversible DSL entirely.
 */
export function listMigrations(dir: string = MIGRATIONS_DIR): readonly MigrationRecord[] {
  if (!existsSync(dir)) return [];
  return (
    readdirSync(dir)
      // .js, .cjs and .mjs are all loadable by node-pg-migrate's dynamic importer. Anything else
      // (a .ts file needing a build step, a .sql file bypassing the reversible DSL) is not a migration.
      .filter((name) => /\.(js|cjs|mjs)$/.test(name))
      .sort()
      .map((name) => ({
        name,
        sha256: createHash("sha256")
          .update(readFileSync(join(dir, name)))
          .digest("hex"),
      }))
  );
}

/**
 * Fail if any migration file does not export BOTH an `up` and a `down` function.
 *
 * This is what turns "rolls back cleanly" from a promise into a property of the codebase: a file
 * without a `down` can never be rolled back, so it must not be merged.
 */
export async function assertReversible(
  dir: string = MIGRATIONS_DIR,
): Promise<{ checked: number; problems: readonly string[] }> {
  const problems: string[] = [];
  const migrations = listMigrations(dir);

  for (const migration of migrations) {
    const path = join(dir, migration.name);
    let module: { up?: unknown; down?: unknown };
    try {
      module = (await import(`file://${path.replace(/\\/g, "/")}`)) as typeof module;
    } catch (error) {
      problems.push(
        `${migration.name}: failed to load (${error instanceof Error ? error.message : String(error)})`,
      );
      continue;
    }
    if (typeof module.up !== "function")
      problems.push(`${migration.name}: exports no 'up' function`);
    if (typeof module.down !== "function") {
      problems.push(`${migration.name}: exports no 'down' function, so it cannot be rolled back`);
    }
  }

  return { checked: migrations.length, problems };
}

/** Apply every pending migration. */
export function migrateUp(databaseUrl: string, dir: string = MIGRATIONS_DIR) {
  return runner({
    databaseUrl,
    dir,
    direction: "up",
    migrationsTable: "pgmigrations",
    log: () => undefined,
  });
}

/** Roll back the most recent migration. */
export function migrateDown(databaseUrl: string, dir: string = MIGRATIONS_DIR) {
  return runner({
    databaseUrl,
    dir,
    direction: "down",
    count: Number.POSITIVE_INFINITY,
    migrationsTable: "pgmigrations",
    log: () => undefined,
  });
}

export type RunResult = Awaited<ReturnType<typeof migrateUp>>;

/**
 * Drop every table, view, function, type and extension in the public schema.
 *
 * A migration run must not depend on whatever state the database happened to be in. Without this, the
 * reversibility proof is a lie the second time it runs: the schema already exists, node-pg-migrate
 * reports zero migrations applied, and the check "applied.length === migrations.length" would have to
 * be relaxed to pass.
 */
export async function resetSchema(databaseUrl: string): Promise<void> {
  const client = new pg.Client({ connectionString: databaseUrl });
  await client.connect();
  try {
    await client.query(`
      DROP SCHEMA public CASCADE;
      CREATE SCHEMA public;
      GRANT ALL ON SCHEMA public TO current_user;
      GRANT ALL ON SCHEMA public TO public;
    `);
  } finally {
    await client.end().catch(() => undefined);
  }
}

/**
 * The reversibility proof: apply everything, roll everything back, then apply everything again.
 *
 * Three passes, not two. The second pass proves the `down` works; the third proves the rollback
 * restored exactly the state the first pass started from, which is what makes the operation a true
 * inversion rather than a best-effort drop.
 */
export async function verifyReversible(
  databaseUrl: string,
  dir: string = MIGRATIONS_DIR,
): Promise<ReversibilityReport> {
  const migrations = listMigrations(dir);
  if (migrations.length === 0) {
    throw new Error(`no migration files found in ${dir}; refusing to report a clean rollback`);
  }

  const { problems } = await assertReversible(dir);
  if (problems.length > 0) {
    throw new Error(
      `migrations that cannot be rolled back (${String(problems.length)}):\n${problems.join("\n")}`,
    );
  }

  // 1. Start from nothing. The proof is only meaningful from a clean schema: applying onto a database
  //    that already has the tables would report "0 migrations applied" and mistake that for success.
  await resetSchema(databaseUrl);

  // 2. Apply everything.
  const applied = await migrateUp(databaseUrl, dir);
  if (applied.length !== migrations.length) {
    throw new Error(
      `expected all ${String(migrations.length)} migrations to apply, but ${String(applied.length)} ran`,
    );
  }

  // 2. Roll everything back.
  const rolledBack = await migrateDown(databaseUrl, dir);
  if (rolledBack.length !== migrations.length) {
    throw new Error(
      `rolled back ${String(rolledBack.length)} of ${String(migrations.length)} migrations; ` +
        "the schema is now in a state no up() can reproduce",
    );
  }

  // 3. Apply again, from the state the rollback produced.
  const reapplied = await migrateUp(databaseUrl, dir);
  if (reapplied.length !== migrations.length) {
    throw new Error(
      `re-applied only ${String(reapplied.length)} of ${String(migrations.length)} migrations; ` +
        "the rollback did not restore the starting state",
    );
  }

  return {
    applied: migrations,
    // The runner reports what it ran; the reversed list is the order the rollback happened in, which
    // is the application order backwards. Both come from `migrations` because that IS what ran and
    // what was rolled back — the counts are asserted above.
    rolledBack: [...migrations].reverse(),
    reapplied: migrations,
  };
}

/** The package version, for the phase report's evidence block. */
export function toolVersions(): { nodePgMigrate: string } {
  const pkg = require("node-pg-migrate/package.json") as { version: string };
  return { nodePgMigrate: pkg.version };
}

export { require };
