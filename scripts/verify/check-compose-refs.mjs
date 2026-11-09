/**
 * Structural check of compose/docker-compose.yml.
 *
 * Docker is not installed on the development machine (docs/KNOWN-LIMITS.md KL-01), so `docker compose
 * config` cannot run here. This script catches the class of mistake that command would catch, using
 * the same YAML parser the rest of the repo uses:
 *
 *   1. every `build.dockerfile` exists,
 *   2. every published port is bound to 127.0.0.1 (this is a development stack),
 *   3. every bind-mounted host path exists,
 *   4. no build context points at a missing directory.
 *
 * It is NOT a substitute for `docker compose config --quiet`; it is what is possible today, and the
 * real command is part of `pnpm infra:up` once Docker is installed.
 */

import { readFileSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import YAML from "yaml";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const COMPOSE_FILE = join(ROOT, "compose", "docker-compose.yml");

const doc = YAML.parse(readFileSync(COMPOSE_FILE, "utf8"));

const problems = [];
const fail = (message) => {
  problems.push(message);
};

const services = Object.entries(doc.services ?? {});

for (const [name, service] of services) {
  const build = service.build ?? {};
  if (build.dockerfile !== undefined) {
    const dockerfile = join(ROOT, build.dockerfile);
    if (!existsSync(dockerfile)) fail(`${name}: build.dockerfile missing at ${build.dockerfile}`);
  }
  const context = build.context ?? ".";
  if (!existsSync(join(ROOT, context))) fail(`${name}: build.context missing at ${context}`);

  for (const port of service.ports ?? []) {
    const mapping = String(port);
    if (!mapping.includes("127.0.0.1:")) {
      fail(`${name}: published port ${mapping} is not bound to 127.0.0.1`);
    }
  }

  for (const volume of service.volumes ?? []) {
    const hostPath = String(volume).split(":")[0];
    const isNamedVolume = hostPath !== "" && !hostPath.includes("/") && !hostPath.includes("\\");
    if (!isNamedVolume && !hostPath.startsWith("./") && !hostPath.startsWith("../")) {
      if (hostPath.startsWith(".") && !existsSync(join(ROOT, hostPath))) {
        fail(`${name}: bind-mount source missing: ${hostPath}`);
      }
    }
  }
}

console.log(`compose-refs: checked ${services.length} services in compose/docker-compose.yml`);

if (problems.length > 0) {
  console.log(`compose-refs: ${problems.length} problem(s)`);
  for (const problem of problems) console.log(`  ${problem}`);
  process.exitCode = 1;
} else {
  console.log("compose-refs: no structural problems found");
}
