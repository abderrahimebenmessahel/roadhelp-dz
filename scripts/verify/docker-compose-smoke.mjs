#!/usr/bin/env node
/**
 * The compose smoke test — cross-platform, no shell dependency.
 *
 * Why this is Node and not bash (docs/PHASE-REPORTS/phase-1.md): the original bash script failed on
 * Windows with "the docker daemon is not reachable" while Docker Desktop was running and the
 * Testcontainers suite had just passed. Two real defects produced that symptom:
 *
 *   1. It ran `docker info` ONCE and gave up. If Docker Desktop is still starting its Linux engine,
 *      the named pipe is not accepting connections yet, so the whole gate dies on the first attempt.
 *      A daemon that is 30 seconds from ready is not an error, it is a wait.
 *   2. It depended on `bash` being on PATH, which on Windows means Git Bash resolving through
 *      whatever shell pnpm happens to spawn.
 *
 * So: Node, an explicit retry with a deadline, `-f compose/docker-compose.yml` always passed
 * explicitly (never relying on the working directory), the stack started if it is down, and any
 * resource this script creates is torn down.
 *
 * Usage:
 *   node scripts/verify/docker-compose-smoke.mjs [--down] [--no-color] [--wait-seconds N]
 *
 *   --down           stop the stack after the checks (default: leave it as we found it)
 *   --wait-seconds   how long to wait for the daemon and for health (default 120)
 *   --no-color       disable ANSI colour
 *
 * Exit code 0 = every check passed.
 */

import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const COMPOSE_FILE = join(ROOT, "compose", "docker-compose.yml");
const ENV_FILE = join(ROOT, ".env");

// ── arguments ──────────────────────────────────────────────────────────────────────────────────────
const argv = process.argv.slice(2);
const options = {
  down: argv.includes("--down"),
  color: !argv.includes("--no-color"),
  waitSeconds: (() => {
    const index = argv.indexOf("--wait-seconds");
    const raw = index === -1 ? undefined : argv[index + 1];
    const parsed = raw === undefined ? Number.NaN : Number.parseInt(raw, 10);
    return Number.isInteger(parsed) && parsed > 0 ? parsed : 120;
  })(),
};

// ── output helpers ─────────────────────────────────────────────────────────────────────────────────
const useColor = options.color && process.stdout.isTTY !== false;
const paint = (code, text) => (useColor ? `\u001b[${code}m${text}\u001b[0m` : text);
const green = (text) => paint(32, text);
const red = (text) => paint(31, text);
const bold = (text) => paint(1, text);
const dim = (text) => paint(2, text);

let step = 0;
let passed = 0;
const failures = [];

function ok(message) {
  step += 1;
  passed += 1;
  process.stdout.write(`  ${green(`[${step}] PASS`)}: ${message}\n`);
}

function no(message, detail) {
  step += 1;
  failures.push(message);
  const suffix = detail ? `\n         ${dim(String(detail))}` : "";
  process.stdout.write(`  ${red(`[${step}] FAIL`)}: ${message}${suffix}\n`);
}

function section(title) {
  process.stdout.write(`\n${bold(title)}\n`);
}

// ── process execution ──────────────────────────────────────────────────────────────────────────────
/**
 * Run a command, capturing everything.
 *
 * `shell: false` deliberately: on Windows, spawning through a shell is what produced the PATH
 * resolution problem in the first place. The Docker CLI is a normal executable on both platforms.
 */
function run(command, args, { timeout = 120_000 } = {}) {
  const result = spawnSync(command, args, {
    cwd: ROOT,
    encoding: "utf8",
    timeout,
    windowsHide: true,
  });
  if (result.error !== undefined && result.error !== null) {
    return { status: null, stdout: "", stderr: String(result.error.message ?? result.error) };
  }
  return {
    status: result.status,
    stdout: result.stdout ?? "",
    stderr: result.stderr ?? "",
  };
}

/** Candidate Docker CLI locations, in the order to try. Windows installs to a user directory. */
function dockerCandidates() {
  const candidates = [];
  const fromPath = run("docker", ["--version"]);
  if (fromPath.status === 0) candidates.push("docker");
  if (process.platform === "win32") {
    candidates.push(
      "C:\\Program Files\\Docker\\Docker\\resources\\bin\\docker.exe",
      "C:\\Program Files\\Docker\\Docker\\resources\\bin\\docker-compose.exe",
    );
  }
  return candidates;
}

/**
 * How to invoke Compose.
 *
 * Compose v2 is a Docker CLI subcommand (`docker compose`); v1 was a standalone binary. Both are
 * probed here rather than assumed: a machine with only v1 gets `docker-compose`, and a machine with
 * neither fails loudly instead of running `docker compose` into a "unknown command" that reads like a
 * daemon problem (found by review: the probe was computed and then discarded).
 */
function composeCommand(dockerBin) {
  const v2 = run(dockerBin, ["compose", "version"]);
  if (v2.status === 0) return [dockerBin, "compose"];
  const v1 = run("docker-compose", ["version"]);
  if (v1.status === 0) return ["docker-compose"];
  return null;
}

function composeArgs(extra = []) {
  return [
    "compose",
    "--project-directory",
    ROOT,
    "-f",
    COMPOSE_FILE,
    "--env-file",
    ENV_FILE,
    ...extra,
  ];
}

// ── the checks ─────────────────────────────────────────────────────────────────────────────────────

/** Wait for the daemon with a deadline, rather than failing on the first attempt. */
function waitForDaemon(dockerBin) {
  const deadline = Date.now() + options.waitSeconds * 1000;
  let lastError = "";
  for (;;) {
    const probe = run(dockerBin, ["info", "--format", "{{.ServerVersion}}"], { timeout: 20_000 });
    if (probe.status === 0) return { ready: true, version: probe.stdout.trim() };
    lastError = probe.stderr.trim().split("\n")[0] ?? "";
    if (Date.now() >= deadline) return { ready: false, error: lastError };
    process.stdout.write(dim(`     … daemon not ready yet, retrying (${lastError})\n`));
    sleep(5000);
  }
}

function sleep(milliseconds) {
  return Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, milliseconds);
}

function waitForService(dockerBin, container, attempts, intervalMs) {
  for (let index = 1; index <= attempts; index += 1) {
    const state = run(dockerBin, ["inspect", "-f", "{{.State.Health.Status}}", container]);
    const value = state.stdout.trim();
    if (value === "healthy") return true;
    sleep(intervalMs);
  }
  return false;
}

function waitForContainerRunning(dockerBin, container, attempts, intervalMs) {
  for (let index = 1; index <= attempts; index += 1) {
    const state = run(dockerBin, ["inspect", "-f", "{{.State.Status}}", container]);
    if (state.stdout.trim() === "running") return true;
    sleep(intervalMs);
  }
  return false;
}

function httpJson(url) {
  const result = run(
    "node",
    [
      "-e",
      `fetch(${JSON.stringify(url)}).then(r=>r.json()).then(j=>process.stdout.write(JSON.stringify(j))).catch(()=>process.exit(1))`,
    ],
    { timeout: 20_000 },
  );
  if (result.status !== 0) return null;
  try {
    return JSON.parse(result.stdout);
  } catch {
    return null;
  }
}

function httpStatus(url) {
  const result = run(
    "node",
    [
      "-e",
      `fetch(${JSON.stringify(url)}).then(r=>process.stdout.write(String(r.status))).catch(()=>process.exit(1))`,
    ],
    { timeout: 20_000 },
  );
  return result.status === 0 ? result.stdout.trim() : "000";
}

function sqlValue(dockerBin, sql) {
  const result = run(dockerBin, [
    "exec",
    "roadhelp-postgres",
    "psql",
    "-U",
    "roadhelp",
    "-d",
    "roadhelp",
    "-tAc",
    sql,
  ]);
  return result.status === 0 ? result.stdout.trim() : "";
}

// ── main ───────────────────────────────────────────────────────────────────────────────────────────

function main() {
  process.stdout.write(`${bold("compose-smoke")}: RoadHelp DZ stack verification\n`);
  process.stdout.write(
    dim(`  compose file: ${COMPOSE_FILE}\n  wait budget: ${options.waitSeconds}s\n`),
  );

  if (!existsSync(COMPOSE_FILE)) {
    no(`compose file missing at ${COMPOSE_FILE}`, "refusing to guess which stack to test");
    return finish();
  }
  ok("the compose file exists");

  if (!existsSync(ENV_FILE)) {
    no(".env is missing", "run: cp .env.example .env");
    return finish();
  }
  ok(".env exists");

  const candidates = dockerCandidates();
  if (candidates.length === 0) {
    no("the Docker CLI was not found", "searched PATH and the standard Windows install locations");
    return finish();
  }
  ok(`the Docker CLI is at ${candidates[0]}`);

  const dockerBin = candidates[0];
  let startedByUs = false;
  const compose = composeCommand(dockerBin);
  if (compose === null) {
    no(
      "no Docker Compose found",
      "neither `docker compose` (v2) nor `docker-compose` (v1) answered `version`",
    );
    return finish();
  }
  const [composeBin, composeSub] = compose;

  section("Daemon");
  const daemon = waitForDaemon(dockerBin);
  if (!daemon.ready) {
    no("the Docker daemon did not become reachable", daemon.error);
    return finish();
  }
  ok(`the Docker daemon is reachable (server ${daemon.version})`);

  section("Stack");
  const config = run(composeBin, [...composeArgs(["config", "--quiet"])], { timeout: 60_000 });
  if (config.status !== 0) no("docker compose config failed", config.stderr.trim().split("\n")[0]);
  else ok("docker compose config parses");

  // Ensure the stack instead of assuming a developer started all of it. `docker compose up -d` is
  // idempotent, so it runs on every pass: it only starts what is missing. It used to run only when
  // NOTHING was running, so a partly created stack sailed through this section and failed further
  // down on a `prometheus` or `grafana` container nobody had created — `pnpm stack:rebuild`
  // recreates just the four app containers, which is exactly how that state comes about.
  const up = run(composeBin, composeArgs(["up", "-d"]), { timeout: 600_000 });
  if (up.status !== 0) {
    no("docker compose up -d failed", up.stderr.trim().split("\n").slice(-3).join("\n"));
    return finish();
  }
  const ps = run(composeBin, composeArgs(["ps", "--services", "--filter", "status=running"]));
  const running = ps.stdout
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
  ok(`docker compose up -d is a no-op for what runs; ${running.length} service(s) running`);
  process.stdout.write(dim(`     ${running.join(", ")}\n`));

  const services = [
    ["postgres", true],
    ["redis", true],
    ["api", true],
    ["worker", true],
    ["web-customer", true],
    ["web-admin", true],
    ["prometheus", true],
    ["grafana", true],
  ];
  for (const [service, needsHealth] of services) {
    const container = `roadhelp-${service}`;
    const healthy = needsHealth
      ? waitForService(dockerBin, container, 24, 5000)
      : waitForContainerRunning(dockerBin, container, 24, 5000);
    if (healthy) ok(`container ${container} is healthy`);
    else {
      const logs = run(dockerBin, ["logs", "--tail", "20", container]);
      no(`container ${container} did not become healthy`, logs.stdout || logs.stderr);
    }
  }

  section("HTTP — the API answers");
  const live = httpJson("http://127.0.0.1:4000/v1/health/live");
  if (live?.status === "live") ok('GET /v1/health/live returns {"status":"live"}');
  else no("GET /v1/health/live", JSON.stringify(live));

  const ready = httpJson("http://127.0.0.1:4000/v1/health/ready");
  if (ready?.status === "ready") ok("GET /v1/health/ready reports ready");
  else no("GET /v1/health/ready", JSON.stringify(ready));

  // The documented base fare, computed by the engine from the database tariff.
  //
  // The assertion is on the SUBTOTAL, not the total, because the total carries the night surcharge
  // when the smoke test runs between 22:00 and 06:00 — and asserting a time-dependent number is how a
  // green suite becomes a red one at 03:00 for no reason at all (found by running this at 05:33).
  // The invariant that matters is that the fare is base + distance + vehicle multiplier, and that a
  // surcharge only ever ADDS to it.
  const quote = httpJson(
    "http://127.0.0.1:4000/v1/tariffs/quote?distanceMeters=10000&vehicleClass=CITADINE",
  );
  const subtotal = quote?.subtotalMinor;
  const total = quote?.total?.amountMinor;
  if (
    typeof subtotal === "number" &&
    subtotal === 124500 &&
    typeof total === "number" &&
    total >= subtotal
  ) {
    ok(
      `the tariff quote returns the documented 1245 DZD subtotal for a 10 km CITADINE trip ` +
        `(total ${String(total)} minor, surcharges included)`,
    );
  } else {
    no("the tariff quote", JSON.stringify(quote));
  }

  // The cap is a product promise, not an optimisation.
  const cap = httpJson(
    "http://127.0.0.1:4000/v1/tariffs/quote?distanceMeters=1000000&vehicleClass=POIDS_LOURD",
  );
  if (cap?.capApplied === true && cap?.total?.amountMinor === 800000) {
    ok("the hard cap holds on a 1 000 km heavy trip");
  } else {
    no("the hard cap", JSON.stringify(cap));
  }

  // A price or a localHour in the query is a protocol error, not a request to ignore (ADR-0010).
  const tampered = httpStatus(
    "http://127.0.0.1:4000/v1/tariffs/quote?distanceMeters=10000&vehicleClass=CITADINE&price=900000",
  );
  if (tampered === "400") ok("a client-supplied price is rejected with 400");
  else no(`a client-supplied price returned HTTP ${tampered}`);

  const tamperedHour = httpStatus(
    "http://127.0.0.1:4000/v1/tariffs/quote?distanceMeters=10000&vehicleClass=CITADINE&localHour=2",
  );
  if (tamperedHour === "400") ok("a client-supplied localHour is rejected with 400");
  else no(`a client-supplied localHour returned HTTP ${tamperedHour}`);

  // The diagnostic must not send a flat tyre to a tow truck.
  const diag = httpJson("http://127.0.0.1:4000/v1/diagnostic");
  const diagResult = diag?.serviceType;
  const diagPost = run(
    "node",
    [
      "-e",
      `fetch('http://127.0.0.1:4000/v1/diagnostic',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({symptoms:['tyre_flat_or_shredded','visible_hole_or_nail']})}).then(r=>r.json()).then(j=>process.stdout.write(JSON.stringify(j))).catch(()=>process.exit(1))`,
    ],
    { timeout: 20_000 },
  );
  let parsedDiagnosis = null;
  try {
    parsedDiagnosis = diagPost.status === 0 ? JSON.parse(diagPost.stdout) : null;
  } catch {
    parsedDiagnosis = null;
  }
  void diagResult;
  if (parsedDiagnosis?.serviceType === "TYRE_CHANGE") {
    ok("the diagnostic maps a flat tyre to a tyre change");
  } else {
    no("the diagnostic", diagPost.stdout || diagPost.stderr);
  }

  section("Web apps");
  for (const [port, name] of [
    [5173, "web-customer"],
    [5174, "web-admin"],
  ]) {
    const status = httpStatus(`http://127.0.0.1:${port}/`);
    if (status === "200") ok(`web app on port ${port} serves its shell (${name})`);
    else no(`web app on port ${port} returned HTTP ${status}`);
  }

  section("Database");
  const postgis = sqlValue(
    dockerBin,
    "SELECT extversion FROM pg_extension WHERE extname='postgis'",
  );
  if (postgis.length > 0 && postgis !== "MISSING") {
    ok(`PostGIS is enabled in the running database (version ${postgis})`);
  } else {
    no("PostGIS is not enabled in the running database");
  }

  if (options.down) {
    const down = run(composeBin, composeArgs(["down"]), { timeout: 300_000 });
    if (down.status === 0) ok("docker compose down stopped the stack cleanly");
    else no("docker compose down failed", down.stderr.trim().split("\n")[0]);
  }

  return finish();
}

function finish() {
  process.stdout.write("\n");
  if (failures.length === 0) {
    process.stdout.write(`${green(bold("compose-smoke: PASS"))} — ${passed} passed, 0 failed\n`);
    process.exitCode = 0;
  } else {
    process.stdout.write(
      `${red(bold("compose-smoke: FAILED"))} — ${passed} passed, ${failures.length} failed\n`,
    );
    for (const failure of failures) process.stdout.write(`  - ${failure}\n`);
    process.exitCode = 1;
  }
}

main();
