/**
 * The integration-test harness: a real PostgreSQL + PostGIS container.
 *
 * `docs/TEST-STRATEGY.md` requires integration tests to run against a real database, not a mock: the
 * invariants that matter in this system (one accepted offer per request, append-only history, a
 * guarded status UPDATE) are database constraints, and a mocked database would pass a test that the
 * real one fails.
 *
 * `passWithNoTests: false` in the integration config means an empty suite is a failure, so this harness
 * existing at all is what keeps `verify:full` honest.
 */

import { PostgreSqlContainer, type StartedPostgreSqlContainer } from "@testcontainers/postgresql";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";

const HERE = dirname(fileURLToPath(import.meta.url));

/** The image the compose stack uses, so the tests exercise the same PostGIS version. */
export const POSTGIS_IMAGE = "postgis/postgis:16-3.4";

export interface TestDatabase {
  readonly container: StartedPostgreSqlContainer;
  readonly connectionString: string;
  /** A client already connected, so a test does not open its own. */
  readonly client: pg.Client;
  stop(): Promise<void>;
}

/**
 * Start a PostGIS container and apply every migration.
 *
 * The migrations are applied by the repository's own `migration-runner.ts`, NOT by a second
 * hand-maintained schema in the tests: a test schema that drifts from the real one is a test that
 * passes while production fails.
 */
export async function startTestDatabase(): Promise<TestDatabase> {
  const container = await new PostgreSqlContainer(POSTGIS_IMAGE)
    .withDatabase("roadhelp_test")
    .withUsername("roadhelp")
    .withPassword("test-password")
    .withCommand(["-c", "statement_timeout=15s"])
    .start();

  const connectionString = `postgresql://${container.getUsername()}:${container.getPassword()}@${container.getHost()}:${container.getPort()}/roadhelp_test`;

  const client = new pg.Client({ connectionString });
  await client.connect();

  // PostGIS is installed by the image; the repo's migrations assume the extensions exist.
  await client.query("CREATE EXTENSION IF NOT EXISTS postgis");
  await client.query("CREATE EXTENSION IF NOT EXISTS btree_gist");
  await client.query("CREATE EXTENSION IF NOT EXISTS pgcrypto");
  await client.end();

  // Apply through the project's own runner, in-process, so the tests and the app use one code path.
  // (An execSync of the CLI would spawn a fresh Node here, and would also break on the space in the
  // repository path "Documents/Ana Hna".)
  const { migrateUp } = await import("../src/db/migration-runner.js");
  await migrateUp(connectionString);

  const freshClient = new pg.Client({ connectionString });
  await freshClient.connect();

  return {
    container,
    connectionString,
    client: freshClient,
    async stop() {
      await freshClient.end().catch(() => undefined);
      await container.stop();
    },
  };
}

/**
 * Run one test body against a fresh PostGIS container.
 *
 * Each `it` gets its own database, so a test that leaves rows behind cannot flake the next one, and
 * no test can depend on another's ordering.
 */
export async function withTestDatabase(body: (db: TestDatabase) => Promise<void>): Promise<void> {
  const db = await startTestDatabase();
  try {
    await body(db);
  } finally {
    await db.stop();
  }
}
