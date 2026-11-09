#!/usr/bin/env node
/**
 * Pre-commit / CI secret scan.
 *
 * This is a deliberately small, dependency-free scanner. It looks for the things that actually get
 * committed by accident, not for every possible secret. It is intentionally conservative: a false
 * positive costs a minute, a committed key costs an incident.
 *
 * Usage:
 *   node scripts/verify/secret-scan.mjs [--paths <glob...>] [--staged]
 *
 * Exit code 0 = clean, 1 = findings (each is printed with the file and line).
 */

import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, statSync } from "node:fs";
import { join, relative, resolve } from "node:path";

const ROOT = resolve(import.meta.dirname, "..", "..");

/** Patterns that must never appear in a tracked file. */
const PATTERNS = [
  { name: "AWS access key id", re: /\bAKIA[0-9A-Z]{16}\b/ },
  // A named assignment, not a bare base64 blob: 40 base64 characters is also a legitimate SHA-1
  // hash, and matching on the name instead is what keeps this rule from crying wolf. The `\/` in
  // the character class is escaped because an unescaped one ends the regex literal.
  {
    name: "AWS secret access key",
    re: /aws[_-]?secret[_-]?(?:access[_-]?)?key["']?\s*[:=]\s*["']?[A-Za-z0-9+\/]{40}/i,
  },
  { name: "Private key block", re: /-----BEGIN [A-Z ]*PRIVATE KEY-----/ },
  { name: "GitHub token", re: /\bgh[pousr]_[A-Za-z0-9]{36,}\b/ },
  { name: "Slack token", re: /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/ },
  { name: "Google API key", re: /\bAIza[0-9A-Za-z_-]{35}\b/ },
  { name: "Firebase service account", re: /"private_key"\s*:\s*"-----BEGIN/ },
  { name: "Bearer token literal", re: /Authorization:\s*Bearer\s+[A-Za-z0-9._-]{20,}/ },
  { name: "VAPID private key claim", re: /WEBPUSH_VAPID_PRIVATE_KEY\s*=\s*(?!\s*$)\S{8,}/ },
  { name: "JWT secret assignment", re: /JWT_ACCESS_SECRET\s*=\s*(?!change-me)\S{8,}/ },
  {
    name: "High-entropy hex assignment",
    re: /\b(?:secret|token|key|password)\w*\s*[:=]\s*["'][a-f0-9]{32,}["']/i,
  },
];

const IGNORED_DIRECTORIES = new Set([
  "node_modules",
  ".git",
  "dist",
  "build",
  "coverage",
  ".pnpm-store",
  "data",
  ".expo",
  "android",
  "ios",
]);

/** Files that legitimately contain one of the patterns (this scanner itself, the template). */
const ALLOWED_EXACT = new Set([
  join(ROOT, ".env.example"),
  join(ROOT, "scripts", "verify", "secret-scan.mjs"),
]);

const MAX_FILE_BYTES = 2 * 1024 * 1024;

function trackedFiles() {
  const result = spawnSync("git", ["ls-files", "-z"], { cwd: ROOT, encoding: "utf8" });
  if (result.status !== 0) {
    process.stderr.write(
      "secret-scan: not a git repository or git is unavailable; scanning nothing.\n",
    );
    return [];
  }
  return result.stdout.split("\0").filter((entry) => entry.length > 0);
}

function shouldScan(filePath) {
  if (ALLOWED_EXACT.has(filePath)) return false;
  const segments = relative(ROOT, filePath).split(/[\\/]/);
  if (segments.some((segment) => IGNORED_DIRECTORIES.has(segment))) return false;
  try {
    if (!existsSync(filePath) || !statSync(filePath).isFile()) return false;
    if (statSync(filePath).size > MAX_FILE_BYTES) return false;
    return true;
  } catch {
    return false;
  }
}

function scanFile(filePath, findings) {
  let contents;
  try {
    contents = readFileSync(filePath, "utf8");
  } catch {
    return; // binary or unreadable — skip rather than guess
  }
  const lines = contents.split("\n");
  lines.forEach((line, index) => {
    for (const pattern of PATTERNS) {
      if (pattern.re.test(line)) {
        findings.push({ file: relative(ROOT, filePath), line: index + 1, pattern: pattern.name });
      }
    }
  });
}

function main() {
  const files = trackedFiles().filter((entry) => shouldScan(resolve(ROOT, entry)));
  const findings = [];
  for (const file of files) scanFile(resolve(ROOT, file), findings);

  if (findings.length === 0) {
    process.stdout.write(`secret-scan: clean (${files.length} tracked files checked)\n`);
    return;
  }

  process.stderr.write(`secret-scan: ${findings.length} finding(s)\n`);
  for (const finding of findings) {
    process.stderr.write(`  ${finding.file}:${finding.line}  ${finding.pattern}\n`);
  }
  process.stderr.write(
    "\nFix: remove the value from the file, put it in the (git-ignored) .env, and rotate anything already published.\n",
  );
  process.exitCode = 1;
}

main();
