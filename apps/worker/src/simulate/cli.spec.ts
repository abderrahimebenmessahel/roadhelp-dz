import { describe, expect, it, vi, afterEach } from "vitest";
import { main, parseCliArgs } from "./cli.js";

function capture<R>(run: () => R): { result: R; stdout: string[]; stderr: string[] } {
  const stdout: string[] = [];
  const stderr: string[] = [];
  const out = vi.spyOn(process.stdout, "write").mockImplementation((chunk) => {
    stdout.push(String(chunk));
    return true;
  });
  const err = vi.spyOn(process.stderr, "write").mockImplementation((chunk) => {
    stderr.push(String(chunk));
    return true;
  });
  try {
    const result = run();
    return { result, stdout, stderr };
  } finally {
    out.mockRestore();
    err.mockRestore();
  }
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("parseCliArgs", () => {
  it("parses the documented invocation", () => {
    const options = parseCliArgs([
      "--providers",
      "200",
      "--requests",
      "500",
      "--seed",
      "42",
      "--dry-run",
    ]);
    expect(options).toEqual({ providers: 200, requests: 500, seed: 42, dryRun: true });
  });

  it("parses the --flag=value form", () => {
    expect(parseCliArgs(["--providers=7", "--requests=9", "--seed=1", "--dry-run=true"])).toEqual({
      providers: 7,
      requests: 9,
      seed: 1,
      dryRun: true,
    });
  });

  it("defaults to the acceptance profile", () => {
    expect(parseCliArgs([])).toEqual({ providers: 200, requests: 500, seed: 42, dryRun: true });
  });

  it("rejects a negative count rather than clamping it", () => {
    expect(() => parseCliArgs(["--providers", "-5"])).toThrow(/invalid/);
  });

  it("rejects a non-integer count", () => {
    expect(() => parseCliArgs(["--requests", "12.5"])).toThrow(/invalid/);
  });

  it("refuses to pretend a real run exists when --dry-run is false", () => {
    expect(() => parseCliArgs(["--dry-run", "false"])).toThrow(/not implemented/);
  });
});

describe("main", () => {
  it("writes exactly one JSON line to stdout and the commentary to stderr", () => {
    const { stdout, stderr } = capture(() =>
      main(["--providers", "5", "--requests", "6", "--seed", "42", "--dry-run"]),
    );

    const lines = stdout
      .join("")
      .split("\n")
      .filter((line) => line.length > 0);
    expect(lines).toHaveLength(1);
    const plan = JSON.parse(lines[0] as string) as {
      stats: { providerCount: number };
      providers: unknown[];
    };
    expect(plan.stats.providerCount).toBe(5);
    expect(plan.providers).toHaveLength(5);
    expect(stderr.join("")).toContain("dry-run — nothing was created over the network");
  });

  it("exits non-zero and writes nothing to stdout on a bad argument", () => {
    const previous = process.exitCode;
    const { stdout } = capture(() => main(["--providers", "-1"]));
    expect(stdout.join("")).toBe("");
    expect(process.exitCode).toBe(1);
    process.exitCode = previous;
  });

  it("reproduces the same plan for the same invocation", () => {
    const first = capture(() =>
      main(["--providers", "20", "--seed", "9", "--dry-run"]),
    ).stdout.join("");
    const second = capture(() =>
      main(["--providers", "20", "--seed", "9", "--dry-run"]),
    ).stdout.join("");
    expect(second).toBe(first);
  });
});
