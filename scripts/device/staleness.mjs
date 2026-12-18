/**
 * Container freshness for the local dev stack.
 *
 * The API, worker and both web apps are bind-mounted from the host's `dist/` trees (see
 * compose/docker-compose.yml), so "the container is running" says nothing about whether it serves
 * the code in this checkout. One check, shared by `pnpm stack:rebuild` and the device scripts:
 *
 *   a container is STALE when it was created before the last git commit that touched the paths it
 *   serves.
 *
 * That is the exact failure that left a 2026-11-16 customer UI running for four weeks while the new
 * proposal-selection UI sat in the tree. The container must be recreated after the code changes;
 * rebuilding host `dist/` alone is not enough for the stamp.
 *
 * Usage:
 *   node scripts/device/staleness.mjs                 # check the four app containers, print table
 *   node scripts/device/staleness.mjs --all           # also show infrastructure containers
 *   node scripts/device/staleness.mjs --json          # machine-readable output for PowerShell
 *   node scripts/device/staleness.mjs --names a,b     # subset (used by device scripts)
 *
 * Exit code: 0 when all selected app containers are fresh, 1 when any is missing or stale.
 */

import { execFileSync } from "node:child_process";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");

/** The four containers that serve code built from this checkout, and the paths each serves. */
export const CONTAINER_SPECS = [
  {
    name: "roadhelp-api",
    service: "api",
    paths: [
      "apps/api",
      "packages/shared",
      "packages/dispatch",
      "packages/api-client",
      "compose/docker-compose.yml",
    ],
  },
  {
    name: "roadhelp-worker",
    service: "worker",
    paths: [
      "apps/worker",
      "packages/shared",
      "packages/dispatch",
      "packages/api-client",
      "compose/docker-compose.yml",
    ],
  },
  {
    name: "roadhelp-web-customer",
    service: "web-customer",
    paths: [
      "apps/web-customer",
      "packages/shared",
      "packages/ui",
      "packages/api-client",
      "compose/docker-compose.yml",
    ],
  },
  {
    name: "roadhelp-web-admin",
    service: "web-admin",
    paths: [
      "apps/web-admin",
      "packages/shared",
      "packages/ui",
      "packages/api-client",
      "compose/docker-compose.yml",
    ],
  },
];

/** True when a container created at `createdIso` predates the last commit (unix seconds). */
export function isOlderThanCommit(createdIso, commitEpochSeconds) {
  if (createdIso === null || createdIso === undefined || commitEpochSeconds === null) return false;
  const createdMs = Date.parse(createdIso);
  if (!Number.isFinite(createdMs)) return true;
  return createdMs < commitEpochSeconds * 1000;
}

/** Last commit time (unix seconds) touching any of `paths`, or null when there is no such commit. */
export function lastCommitEpoch(paths, root = ROOT) {
  try {
    const output = execFileSync("git", ["log", "-1", "--format=%ct", "--", ...paths], {
      cwd: root,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
    if (output.length === 0) return null;
    const parsed = Number(output);
    return Number.isFinite(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

/** Inspect one container. Returns null when Docker says it does not exist. */
export function inspectContainer(name) {
  let raw;
  try {
    raw = execFileSync("docker", ["inspect", name], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    });
  } catch {
    return null;
  }
  const parsed = JSON.parse(raw);
  const one = Array.isArray(parsed) ? parsed[0] : parsed;
  if (one === undefined) return null;
  return {
    created: one.Created ?? null,
    health: one.State?.Health?.Status ?? null,
    status: one.State?.Status ?? null,
  };
}

/** All container names Docker currently lists for this project, in a stable order. */
export function listContainers() {
  try {
    const names = execFileSync("docker", ["ps", "--format", "{{.Names}}"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    })
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line.length > 0);
    return [...new Set(names)].sort();
  } catch {
    return [];
  }
}

export function checkContainers({
  root = ROOT,
  names = CONTAINER_SPECS.map((spec) => spec.name),
  inspect = inspectContainer,
  commitEpoch = (paths) => lastCommitEpoch(paths, root),
} = {}) {
  const selected = CONTAINER_SPECS.filter((spec) => names.includes(spec.name));
  const results = selected.map((spec) => {
    const container = inspect(spec.name);
    const commit = commitEpoch(spec.paths);
    if (container === null) {
      return {
        name: spec.name,
        service: spec.service,
        exists: false,
        created: null,
        status: null,
        health: null,
        lastCommit: commit,
        stale: true,
        reason: "container does not exist; run pnpm stack:rebuild",
        paths: spec.paths,
      };
    }
    const stale = isOlderThanCommit(container.created, commit);
    return {
      name: spec.name,
      service: spec.service,
      exists: true,
      created: container.created,
      status: container.status,
      health: container.health,
      lastCommit: commit,
      stale,
      reason: stale
        ? "container was created before the last commit that touched what it serves"
        : null,
      paths: spec.paths,
    };
  });
  return {
    checkedAt: new Date().toISOString(),
    containers: results,
    stale: results.some((r) => r.stale),
  };
}

export function formatLocal(iso) {
  if (iso === null || iso === undefined) return "unknown";
  const date = new Date(iso);
  if (!Number.isFinite(date.getTime())) return "unknown";
  const pad = (value) => String(value).padStart(2, "0");
  return (
    `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ` +
    `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`
  );
}

function formatCommit(epochSeconds) {
  if (epochSeconds === null || epochSeconds === undefined) return "no commit";
  return formatLocal(new Date(epochSeconds * 1000).toISOString());
}

function printTable(report, allContainers) {
  const appRows = report.containers;
  const rows = [];
  for (const row of appRows) {
    rows.push({
      name: row.name,
      created: formatLocal(row.created),
      commit: formatCommit(row.lastCommit),
      verdict: row.stale ? `STALE: ${row.reason}` : "OK",
    });
  }
  if (allContainers) {
    const shown = new Set(appRows.map((row) => row.name));
    for (const name of listContainers()) {
      if (shown.has(name)) continue;
      const inspected = inspectContainer(name);
      rows.push({
        name,
        created: formatLocal(inspected?.created ?? null),
        commit: "—",
        verdict: "infra (no source check)",
      });
    }
  }
  const widths = {
    name: Math.max(9, ...rows.map((row) => row.name.length)),
    created: Math.max(7, ...rows.map((row) => row.created.length)),
    commit: Math.max(11, ...rows.map((row) => row.commit.length)),
  };
  console.log(
    `${"Container".padEnd(widths.name)}  ${"Created".padEnd(widths.created)}  ${"Last commit".padEnd(widths.commit)}  Status`,
  );
  for (const row of rows) {
    console.log(
      `${row.name.padEnd(widths.name)}  ${row.created.padEnd(widths.created)}  ${row.commit.padEnd(widths.commit)}  ${row.verdict}`,
    );
  }
}

function parseNames(argv) {
  const index = argv.indexOf("--names");
  if (index === -1) return null;
  const value = argv[index + 1];
  if (value === undefined) throw new Error("--names needs a comma-separated list");
  return value
    .split(",")
    .map((name) => name.trim())
    .filter((name) => name.length > 0);
}

const isMain =
  process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const argv = process.argv.slice(2);
  const names = parseNames(argv);
  const report = checkContainers(names === null ? {} : { names });
  if (argv.includes("--json")) {
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  } else {
    printTable(report, argv.includes("--all"));
    if (report.stale) {
      console.log("");
      console.log("Some app containers are stale. Rebuild and recreate them with:");
      console.log("  pnpm stack:rebuild");
    }
  }
  process.exitCode = report.stale ? 1 : 0;
}
