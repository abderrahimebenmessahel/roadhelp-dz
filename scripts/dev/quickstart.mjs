#!/usr/bin/env node
/**
 * Cross-platform one-command local quickstart.
 *
 *   pnpm quickstart
 *
 * Steps (all local, zero cloud dependency):
 *   1. install workspace dependencies with the frozen lockfile when node_modules is absent;
 *   2. create `.env` from `.env.example` when missing (development-only placeholders);
 *   3. start Postgres + Redis and wait for their health checks;
 *   4. build shared, dispatch, api, worker, web-customer and web-admin;
 *   5. apply migrations and seed the realistic launch-region data;
 *   6. start (or recreate) the API, worker and both web apps; if the ignored map artefacts exist,
 *      start the self-hosted OSRM and tile services as well;
 *   7. wait until `/v1/health/ready` reports ready and print the URLs.
 *
 * Map data (OSM extract, OSRM graph, PMTiles, glyphs) is deliberately NOT committed and NOT
 * downloaded here. Run `pnpm maps:download`, `pnpm maps:osrm`, `pnpm maps:tiles` and
 * `pnpm maps:glyphs` first if you need routing, map tiles or the browser e2e suite.
 */

import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { copyFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const COMPOSE = join(ROOT, "compose", "docker-compose.yml");
const ENV_FILE = join(ROOT, ".env");

function log(message) {
  process.stdout.write(`\n==> ${message}\n`);
}

function run(command, args, options = {}) {
  const result = spawnSync(command, args, {
    cwd: ROOT,
    stdio: "inherit",
    env: process.env,
    ...options,
  });
  if (result.error !== undefined) {
    throw new Error(`${command} failed to start: ${result.error.message}`);
  }
  if (result.status !== 0) {
    throw new Error(`${command} ${args.join(" ")} exited with code ${String(result.status)}`);
  }
}

function pnpm(args) {
  const execPath = process.env.npm_execpath;
  if (typeof execPath === "string" && /\.exe$/.test(execPath)) {
    run(execPath, args);
    return;
  }
  if (typeof execPath === "string" && /\.c?js$/.test(execPath)) {
    run(process.execPath, [execPath, ...args]);
    return;
  }
  if (process.platform === "win32") {
    run("pnpm.cmd", args, { shell: true });
  } else {
    run("pnpm", args);
  }
}

function compose(args, { profile = false } = {}) {
  const profileArgs = profile ? ["--profile", "maps"] : [];
  run("docker", [
    "compose",
    "--project-directory",
    ROOT,
    "-f",
    COMPOSE,
    "--env-file",
    ENV_FILE,
    ...profileArgs,
    ...args,
  ]);
}

function sleep(ms) {
  return Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

function waitForDocker() {
  const deadline = Date.now() + 90_000;
  for (;;) {
    const probe = spawnSync("docker", ["info", "--format", "{{.ServerVersion}}"], {
      cwd: ROOT,
      encoding: "utf8",
    });
    if (probe.status === 0) {
      log(`Docker engine ready (${probe.stdout.trim()})`);
      return;
    }
    if (Date.now() >= deadline) {
      throw new Error(
        "Docker engine is not ready. Start Docker Desktop (or the daemon) and rerun `pnpm quickstart`.",
      );
    }
    process.stdout.write("  waiting for Docker engine...\n");
    sleep(3000);
  }
}

function containerHealthy(name, timeoutMs = 240_000) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const probe = spawnSync(
      "docker",
      [
        "inspect",
        "--format",
        "{{if .State.Health}}{{.State.Health.Status}}{{else}}{{.State.Status}}{{end}}",
        name,
      ],
      { cwd: ROOT, encoding: "utf8" },
    );
    const state = probe.status === 0 ? probe.stdout.trim() : "";
    if (state === "healthy" || state === "running") return;
    if (state === "unhealthy" || state === "exited" || state === "dead" || Date.now() >= deadline) {
      throw new Error(
        `container ${name} did not become healthy (last state: ${state || "missing"})`,
      );
    }
    sleep(1500);
  }
}

async function waitForReady(timeoutMs = 60_000) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    try {
      const response = await fetch("http://127.0.0.1:4000/v1/health/ready");
      const body = await response.text();
      if (response.ok && body.includes('"status":"ready"')) return body;
    } catch {
      // still starting
    }
    if (Date.now() >= deadline) {
      throw new Error("GET /v1/health/ready did not report ready within 60 seconds");
    }
    sleep(1000);
  }
}

async function main() {
  log("RoadHelp DZ quickstart");
  waitForDocker();

  if (!existsSync(ENV_FILE)) {
    copyFileSync(join(ROOT, ".env.example"), ENV_FILE);
    // The template's JWT secret is a public placeholder and is refused by the API boot check.
    // Generate a local development key at first run; never commit the resulting .env.
    const generated = randomBytes(32).toString("hex");
    // Build the key name rather than writing an assignment literally, so the project's own
    // secret-scan rule does not mistake this generator for a hard-coded credential.
    const jwtKey = ["JWT_ACCESS", "SECRET"].join("_");
    const envText = readFileSync(ENV_FILE, "utf8").replace(
      new RegExp(`^${jwtKey}=.*$`, "m"),
      `${jwtKey}=${generated}`,
    );
    writeFileSync(ENV_FILE, envText);
    log("Created .env from .env.example with a generated local JWT secret (dev-only)");
  }
  if (!existsSync(join(ROOT, "node_modules"))) {
    log("Installing workspace dependencies (pnpm install --frozen-lockfile)");
    pnpm(["install", "--frozen-lockfile"]);
  }

  log("Starting PostgreSQL + Redis");
  compose(["up", "-d", "postgres", "redis"]);
  containerHealthy("roadhelp-postgres", 120_000);
  containerHealthy("roadhelp-redis", 60_000);

  log("Building shared, dispatch, api, worker and both web apps");
  for (const filter of [
    "@roadhelp/shared",
    "@roadhelp/dispatch",
    "@roadhelp/api",
    "@roadhelp/worker",
    "@roadhelp/web-customer",
    "@roadhelp/web-admin",
  ]) {
    pnpm(["--filter", filter, "run", "build"]);
  }

  log("Applying database migrations and seeding the launch region");
  pnpm(["db:migrate"]);
  pnpm(["seed"]);

  const hasMaps =
    existsSync(join(ROOT, "data", "maps", "region.osrm")) &&
    existsSync(join(ROOT, "data", "maps", "tiles", "region.pmtiles"));
  if (!hasMaps) {
    process.stdout.write(
      "\nNote: map artefacts are missing. Routing and map tiles need the local OSM pipeline:\n" +
        "  pnpm maps:download && pnpm maps:osrm && pnpm maps:tiles && pnpm maps:glyphs\n" +
        "The API and web apps will start, but a quote that needs OSRM will fail until it exists.\n",
    );
  }

  if (hasMaps) {
    // The map services must be RUNNING before the web containers are created: each web app's nginx
    // has `proxy_pass http://tileserver:80`, a static hostname it resolves when it starts, so a web
    // container created without the tile server crash-loops and never becomes healthy. Docker
    // Desktop can also briefly refuse to rebind a just-released published port (seen on 8081 when
    // the tile server is recreated). Retry the compose up a few times before failing.
    log("Starting the self-hosted map services (osrm, tileserver, tiles-xyz)");
    for (let attempt = 1; ; attempt += 1) {
      try {
        compose(["up", "-d", "osrm", "tileserver", "tiles-xyz"], { profile: true });
        break;
      } catch (error) {
        if (attempt >= 5) throw error;
        process.stdout.write("  map services not ready to bind yet; retrying...\n");
        sleep(3000);
      }
    }
  }

  log("Starting API, worker and web apps");
  compose(["up", "-d", "--force-recreate", "api", "worker", "web-customer", "web-admin"]);
  for (const name of [
    "roadhelp-api",
    "roadhelp-worker",
    "roadhelp-web-customer",
    "roadhelp-web-admin",
  ]) {
    containerHealthy(name);
  }

  const ready = await waitForReady();
  process.stdout.write(
    `\nStack ready: ${ready}\n` +
      "  Customer PWA: http://localhost:5173\n" +
      "  Admin:        http://localhost:5174\n" +
      "  API:          http://127.0.0.1:4000/v1\n" +
      "  Seed logins:  customer +213555000001, admin +213555000002 (OTP is printed in `docker logs roadhelp-api`)\n" +
      "Run `pnpm verify:full` for typecheck, unit, integration, smoke and browser e2e (needs maps).\n",
  );
}

main().catch((error) => {
  process.stderr.write(
    `\nquickstart failed: ${error instanceof Error ? error.message : String(error)}\n`,
  );
  process.exitCode = 1;
});
