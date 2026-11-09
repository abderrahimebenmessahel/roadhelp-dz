/**
 * Finalise the CommonJS build of @roadhelp/shared.
 *
 * Why this exists: `tsc` is told to emit CommonJS (`tsconfig.build.json`), but the parent
 * package.json declares `"type": "module"`, and Node decides how to *interpret* an emitted `.js`
 * file from the nearest package.json — which would be the parent. A CJS payload labelled as ESM
 * fails at runtime with a confusing "exports is not defined" or by silently doing nothing.
 *
 * The standard fix is a nested package.json in the output directory that flips the type for exactly
 * that directory and nothing else. It is generated rather than committed because it is derived, and
 * because a stale copy would survive a change to the parent's type.
 *
 * Runs as part of `pnpm --filter @roadhelp/shared run build`.
 */

import { writeFileSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const DIST = join(dirname(fileURLToPath(import.meta.url)), "..", "dist");

try {
  if (!statSync(DIST).isDirectory()) {
    process.stderr.write("finalise-dist: dist/ is missing; run tsc -p tsconfig.build.json first\n");
    process.exitCode = 1;
  }
} catch {
  process.stderr.write("finalise-dist: dist/ is missing; run tsc -p tsconfig.build.json first\n");
  process.exitCode = 1;
}

if (process.exitCode === undefined) {
  writeFileSync(
    join(DIST, "package.json"),
    `${JSON.stringify({ type: "commonjs", main: "index.js", types: "index.d.ts" }, null, 2)}\n`,
  );
  process.stdout.write("finalise-dist: dist/package.json written (CommonJS interpretation)\n");
}
