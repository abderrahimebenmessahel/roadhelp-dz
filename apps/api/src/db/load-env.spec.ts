import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { loadEnvFile, parseEnvFile } from "./load-env.js";

const temporaryDirectories: string[] = [];

afterEach(() => {
  for (const directory of temporaryDirectories.splice(0)) {
    rmSync(directory, { recursive: true, force: true });
  }
});

describe("parseEnvFile", () => {
  it("parses comments, blank lines, CRLF, export prefixes and quoted values", () => {
    const values = parseEnvFile(
      [
        "# comment",
        "",
        "DATABASE_URL=postgresql://roadhelp:secret@localhost:5432/roadhelp",
        "export PROPOSAL_TTL_SECONDS=60",
        'QUOTED="value with spaces"',
        "SINGLE='single value'",
        "NOT A LINE",
      ].join("\r\n"),
    );
    expect(values).toEqual({
      DATABASE_URL: "postgresql://roadhelp:secret@localhost:5432/roadhelp",
      PROPOSAL_TTL_SECONDS: "60",
      QUOTED: "value with spaces",
      SINGLE: "single value",
    });
  });
});

describe("loadEnvFile", () => {
  it("loads missing keys and never overwrites a value already in the environment", () => {
    const root = mkdtempSync(join(tmpdir(), "roadhelp-env-"));
    temporaryDirectories.push(root);
    writeFileSync(join(root, ".env"), "DATABASE_URL=from-file\nPROPOSAL_TTL_SECONDS=60\n", "utf8");
    const env: NodeJS.ProcessEnv = { DATABASE_URL: "from-environment" };
    const result = loadEnvFile(env, root);
    expect(result.path).toBe(join(root, ".env"));
    expect(result.applied).toEqual(["PROPOSAL_TTL_SECONDS"]);
    expect(env["DATABASE_URL"]).toBe("from-environment");
    expect(env["PROPOSAL_TTL_SECONDS"]).toBe("60");
  });

  it("returns null path when there is no .env", () => {
    const root = mkdtempSync(join(tmpdir(), "roadhelp-env-"));
    temporaryDirectories.push(root);
    const env: NodeJS.ProcessEnv = {};
    expect(loadEnvFile(env, root)).toEqual({ path: null, applied: [] });
    expect(env).toEqual({});
  });
});
