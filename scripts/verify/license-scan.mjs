/**
 * Dependency licence scan.
 *
 * Runs `pnpm licenses list --json` against the installed workspace and classifies every licence
 * against the project's Apache-2.0 distribution policy:
 *
 *   - permissive licences (MIT, ISC, Apache-2.0, BSD-2/3-Clause, 0BSD, BlueOak-1.0.0, Python-2.0,
 *     MIT-0) are allowed;
 *   - MPL-2.0 is allowed as a weak, file-level copyleft with its notices retained (axe-core is a
 *     dev/test dependency; lightningcss is a build-time dependency);
 *   - copyleft licences (GPL, AGPL, LGPL, SSPL, BUSL, CC-BY-SA, EUPL, OSL) and any unrecognised or
 *     missing licence are reported as incompatible/unknown and fail the scan.
 *
 * Exit code 0 = no incompatible or unknown licence; 1 = findings.
 *
 * Usage: node scripts/verify/license-scan.mjs [--json]
 */

import { spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");

const ALLOWED = new Set([
  "Apache-2.0",
  "MIT",
  "MIT-0",
  "ISC",
  "BSD-2-Clause",
  "BSD-3-Clause",
  "0BSD",
  "BlueOak-1.0.0",
  "Python-2.0",
  "OFL-1.1",
  "CC0-1.0",
  "Unlicense",
  "Zlib",
  "MPL-2.0",
  "(MIT OR CC0-1.0)",
]);

/** Legacy SPDX identifiers whose LICENSE text was verified to be BSD-3-Clause. */
const LEGACY_BSD_VERIFIED = new Map([["parse-cache-control", "BSD-3-Clause"]]);

const INCOMPATIBLE_PATTERNS = [
  /^GPL/i,
  /^AGPL/i,
  /^LGPL/i,
  /^SSPL/i,
  /^BUSL/i,
  /^CC-BY-SA/i,
  /^EUPL/i,
  /^OSL/i,
];

function loadLicences() {
  const args = ["licenses", "list", "--json"];
  const options = {
    cwd: ROOT,
    encoding: "utf8",
    maxBuffer: 128 * 1024 * 1024,
  };
  // When invoked through `pnpm license:scan`, npm_execpath points at pnpm's JS entrypoint and can
  // be run with the current Node binary on every platform. A direct `node scripts/...` on Windows
  // needs the cmd shim; using the shell there only constructs arguments we control.
  const npmExecPath = process.env.npm_execpath;
  const result =
    typeof npmExecPath === "string" && /\.c?js$/.test(npmExecPath)
      ? spawnSync(process.execPath, [npmExecPath, ...args], options)
      : typeof npmExecPath === "string" && /\.exe$/.test(npmExecPath)
        ? spawnSync(npmExecPath, args, options)
        : process.platform === "win32"
          ? spawnSync("pnpm.cmd", args, { ...options, shell: true })
          : spawnSync("pnpm", args, options);
  if (result.error !== undefined || result.status !== 0) {
    throw new Error(
      `pnpm licenses list failed: ${result.error?.message ?? result.stderr ?? `exit ${String(result.status)}`}`,
    );
  }
  return JSON.parse(result.stdout);
}

function classify(groups) {
  const rows = [];
  const counts = new Map();
  let total = 0;
  for (const [rawLicense, packages] of Object.entries(groups)) {
    const packagesList = Array.isArray(packages) ? packages : [];
    for (const pkg of packagesList) {
      const name = String(pkg.name ?? "<unknown>");
      const license = String(pkg.license ?? rawLicense ?? "<missing>");
      const normalized = LEGACY_BSD_VERIFIED.get(name) ?? license;
      let status = "allowed";
      if (ALLOWED.has(normalized)) status = "allowed";
      else if (INCOMPATIBLE_PATTERNS.some((pattern) => pattern.test(normalized))) {
        status = "incompatible";
      } else status = "unknown";
      rows.push({
        name,
        version: Array.isArray(pkg.versions) ? pkg.versions.join(",") : "",
        license: normalized,
        declaredLicense: license,
        status,
      });
      counts.set(normalized, (counts.get(normalized) ?? 0) + 1);
      total += 1;
    }
  }
  rows.sort((a, b) => a.name.localeCompare(b.name));
  return { rows, counts, total };
}

function main() {
  const groups = loadLicences();
  const { rows, counts, total } = classify(groups);
  const incompatible = rows.filter((row) => row.status === "incompatible");
  const unknown = rows.filter((row) => row.status === "unknown");
  const weakCopyleft = rows.filter((row) => row.license === "MPL-2.0");
  const legacy = rows.filter((row) => row.declaredLicense !== row.license);

  if (process.argv.includes("--json")) {
    process.stdout.write(
      `${JSON.stringify({ total, counts: Object.fromEntries([...counts].sort()), incompatible, unknown, weakCopyleft, legacy }, null, 2)}\n`,
    );
  } else {
    process.stdout.write(`license-scan: ${String(total)} installed packages checked\n`);
    for (const [license, count] of [...counts].sort((a, b) => a[0].localeCompare(b[0]))) {
      process.stdout.write(`  ${license.padEnd(22)} ${String(count)}\n`);
    }
    if (weakCopyleft.length > 0) {
      process.stdout.write(`  weak copyleft (MPL-2.0, file-level; notices retained):\n`);
      for (const row of weakCopyleft) {
        process.stdout.write(`    ${row.name}@${row.version}\n`);
      }
    }
    if (legacy.length > 0) {
      process.stdout.write(`  legacy identifiers verified from LICENSE text:\n`);
      for (const row of legacy) {
        process.stdout.write(
          `    ${row.name}@${row.version}: ${row.declaredLicense} -> ${row.license}\n`,
        );
      }
    }
    process.stdout.write(
      `  incompatible: ${String(incompatible.length)}; unknown: ${String(unknown.length)}\n`,
    );
    for (const row of incompatible) {
      process.stdout.write(`  INCOMPATIBLE ${row.name}@${row.version}: ${row.license}\n`);
    }
    for (const row of unknown) {
      process.stdout.write(`  UNKNOWN ${row.name}@${row.version}: ${row.license}\n`);
    }
  }

  if (incompatible.length > 0 || unknown.length > 0) {
    process.exitCode = 1;
  }
}

main();
