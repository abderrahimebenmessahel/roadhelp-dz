#!/usr/bin/env node
/**
 * Reproduce the EXACT autolinking command React Native's Gradle plugin runs.
 *
 * `android/settings.gradle` configures React Settings to run:
 *
 *   node --no-warnings --eval "require(require.resolve('expo-modules-autolinking',
 *     { paths: [require.resolve('expo/package.json')] }))(process.argv.slice(1))"
 *     react-native-config --json --platform android
 *
 * with `android/` as the working directory and WITHOUT the NODE_PATH that pnpm's `.bin` shim sets.
 * Running the shim instead lets Expo's own react-native.config.js resolve a dependency it cannot
 * resolve in the Gradle process, hiding the cloud-build failure. This script spawns the exact form.
 *
 * Usage: node scripts/device/autolinking-config.cjs <app-root>
 * Prints the JSON React Native Gradle consumes; exits non-zero on failure.
 */

const path = require("node:path");
const { spawnSync } = require("node:child_process");

const appRoot = process.argv[2];
if (appRoot === undefined) {
  console.error("usage: node scripts/device/autolinking-config.cjs <app-root>");
  process.exit(2);
}

const android = path.join(appRoot, "android");
const evaluator =
  "require(require.resolve('expo-modules-autolinking', { paths: [require.resolve('expo/package.json')] }))(process.argv.slice(1))";

// The Gradle process does not set NODE_PATH; a pnpm shim does. Clear it so the check cannot be fooled.
const environment = { ...process.env };
delete environment.NODE_PATH;

const result = spawnSync(
  process.execPath,
  ["--no-warnings", "--eval", evaluator, "react-native-config", "--json", "--platform", "android"],
  { cwd: android, env: environment, encoding: "utf8" },
);

if (result.status !== 0) {
  if (result.stderr) process.stderr.write(result.stderr);
  process.exit(result.status ?? 1);
}
process.stdout.write(result.stdout);
