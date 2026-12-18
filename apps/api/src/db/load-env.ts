/**
 * Load the repository's `.env` into `process.env` without overwriting an existing value.
 *
 * The container stack gets its environment from `env_file: .env`, but the database CLI is also run
 * from the host (`pnpm db:migrate` in PowerShell or a terminal). On the host nothing has loaded the
 * root `.env`, so `DATABASE_URL` was unset even though the database was already migrated and the
 * file was right there. Loading it here makes the root `db:*` and `seed` scripts work from any shell
 * without exporting variables by hand, while a container or CI that already set `DATABASE_URL`
 * keeps its own value.
 */

import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
/** `apps/api/src/db` and `apps/api/dist/db` are both four levels below the repository root. */
const REPO_ROOT = resolve(HERE, "../../../..");

export interface EnvLoadResult {
  /** The file that was read, or null when it does not exist. */
  readonly path: string | null;
  /** Variable names copied into the target environment. */
  readonly applied: readonly string[];
}

/** Parse simple `KEY=VALUE` lines. Comments, blank lines, CRLF and quoted values are handled. */
export function parseEnvFile(text: string): Record<string, string> {
  const values: Record<string, string> = {};
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (line.length === 0 || line.startsWith("#")) continue;
    const withoutExport = line.startsWith("export ") ? line.slice("export ".length).trim() : line;
    const equals = withoutExport.indexOf("=");
    if (equals <= 0) continue;
    const key = withoutExport.slice(0, equals).trim();
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) continue;
    let value = withoutExport.slice(equals + 1).trim();
    if (
      value.length >= 2 &&
      ((value.startsWith('"') && value.endsWith('"')) ||
        (value.startsWith("'") && value.endsWith("'")))
    ) {
      value = value.slice(1, -1);
    }
    values[key] = value;
  }
  return values;
}

/** Load `root/.env` into `env`, keeping values that are already set. */
export function loadEnvFile(
  env: NodeJS.ProcessEnv = process.env,
  root: string = REPO_ROOT,
): EnvLoadResult {
  const path = resolve(root, ".env");
  if (!existsSync(path)) return { path: null, applied: [] };
  const parsed = parseEnvFile(readFileSync(path, "utf8"));
  const applied: string[] = [];
  for (const [key, value] of Object.entries(parsed)) {
    if (env[key] === undefined) {
      env[key] = value;
      applied.push(key);
    }
  }
  return { path, applied };
}
