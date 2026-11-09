/**
 * The simulator command line.
 *
 * `pnpm simulate -- --providers 200 --requests 500 --seed 42 --dry-run`
 *
 * It writes ONE JSON line to stdout and nothing else, so the output is machine-readable and a phase
 * report can paste it verbatim. `--dry-run` is the default and only mode today: it does not touch the
 * network, because creating requests needs the dispatch engine (Phase 2, backlog B-12).
 */

import { z } from "zod";
import { planSimulation } from "./simulator.js";

const argsSchema = z.object({
  providers: z.coerce.number().int().nonnegative().default(200),
  requests: z.coerce.number().int().nonnegative().default(500),
  seed: z.coerce.number().int().default(42),
  /** Ignored today, and enforced: the real (networked) mode must be added explicitly in Phase 2. */
  dryRun: z.boolean().default(true),
});

/** Write a line to stderr as one call, so the contract stays one-JSON-line on stdout. */
function note(message: string): void {
  process.stderr.write(`${message}\n`);
}

export function parseCliArgs(argv: readonly string[]): z.infer<typeof argsSchema> {
  const flags: Record<string, string> = {};
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index];
    if (token === undefined) continue;
    if (!token.startsWith("--")) continue;
    const [name, inline] = token.slice(2).split("=");
    if (name === undefined || name.length === 0) continue;
    if (inline !== undefined) {
      flags[name] = inline;
      continue;
    }
    const next = argv[index + 1];
    if (next !== undefined && !next.startsWith("--")) {
      flags[name] = next;
      index += 1;
      continue;
    }
    // A bare flag is a boolean true.
    flags[name] = "true";
  }

  // Zod's `boolean()` rejects the string "true", and `coerce.boolean()` would read any non-empty
  // string as true — so the flag is normalised here, where the two spellings are visible.
  const dryRunRaw = flags["dry-run"];
  const dryRun =
    dryRunRaw === undefined || dryRunRaw === "true"
      ? true
      : dryRunRaw === "false"
        ? false
        : undefined;

  const parsed = argsSchema.safeParse({
    providers: flags["providers"],
    requests: flags["requests"],
    seed: flags["seed"],
    dryRun,
  });

  if (!parsed.success) {
    note(`the simulator received invalid arguments (${argv.join(" ")}):`);
    for (const issue of parsed.error.issues) note(`  - ${issue.path.join(".")}: ${issue.message}`);
    note("usage: --providers <n> --requests <n> --seed <n> --dry-run");
    process.exitCode = 1;
    throw new Error("invalid simulator arguments");
  }

  if (parsed.data.dryRun !== true) {
    // Only `--dry-run` exists, so any other value is an operator asking for something unbuilt.
    throw new Error(
      "A non-dry-run simulation is not implemented (Phase 2, backlog B-12). Pass --dry-run.",
    );
  }
  return parsed.data;
}

export function main(argv: readonly string[] = process.argv.slice(2)): void {
  let options;
  try {
    options = parseCliArgs(argv);
  } catch (error) {
    note(`error: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
    return;
  }

  const plan = planSimulation(options);
  note(
    `plan built: ${String(plan.stats.providerCount)} providers (${String(plan.stats.onlineProviders)} online), ` +
      `${String(plan.stats.requestCount)} requests, ${plan.stats.area}, seed ${String(plan.seed)}; ` +
      `dry-run — nothing was created over the network (Phase 2, B-12)`,
  );
  process.stdout.write(`${JSON.stringify(plan)}\n`);
}

// Only run when executed directly, so importing the module in a test has no side effects.
if (
  process.argv[1] !== undefined &&
  import.meta.url.endsWith(process.argv[1].replace(/^.*[\\/]/, ""))
) {
  main();
}
