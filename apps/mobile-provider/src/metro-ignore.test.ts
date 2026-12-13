/**
 * Metro's ignore list, tested where it can be tested cheaply.
 *
 * The failure this prevents: without watchman, Metro's FallbackWatcher walks node_modules and calls
 * `lstat` on each entry; Windows answered EACCES for a `.bin` shim and the dev server died. The crawl
 * prunes a directory when its path matches `resolver.blockList` (createFileMap passes blockList as
 * `ignorePattern`, and FallbackWatcher's `recReaddir` uses it as `filterDir`), so these patterns are
 * the durable half of the fix. The other half is `device:doctor` reporting unreadable entries.
 *
 * Both separators are asserted because Metro has TWO crawl paths: the node crawler tests a native
 * Windows path, while FallbackWatcher normalizes to `/` first.
 */

import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";

// The app's Metro config is CommonJS and outside `src`, so it is loaded the way Metro loads it.
const load = createRequire(import.meta.url);
const { METRO_IGNORED_PATHS, withMetroIgnores } = load("../metro-ignore.js") as {
  readonly METRO_IGNORED_PATHS: readonly RegExp[];
  readonly withMetroIgnores: (blockList?: RegExp | readonly RegExp[]) => readonly RegExp[];
};

function ignored(path: string): boolean {
  return METRO_IGNORED_PATHS.some((pattern) => pattern.test(path));
}

describe("Metro's ignored paths", () => {
  it("ignores the exact path that crashed on Windows, with either separator", () => {
    expect(ignored("C:\\repo\\node_modules\\node-exports-info\\node_modules\\.bin\\semver")).toBe(
      true,
    );
    expect(ignored("/repo/node_modules/node-exports-info/node_modules/.bin/semver")).toBe(true);
  });

  it("ignores a root or package-level .bin and .cache directory itself", () => {
    expect(ignored("/repo/node_modules/.bin")).toBe(true);
    expect(ignored("C:\\repo\\node_modules\\.bin")).toBe(true);
    expect(ignored("/repo/node_modules/.pnpm/pkg@1/node_modules/pkg/node_modules/.cache")).toBe(
      true,
    );
  });

  it("ignores pnpm's transient task state and conflict folders, but not the real store", () => {
    expect(ignored("/repo/node_modules/.pnpm-task-run-state-v1/start.lock")).toBe(true);
    expect(ignored("C:\\repo\\node_modules\\.ignored_eslint\\package.json")).toBe(true);
    expect(ignored("/repo/node_modules/.pnpm/expo@52.0.49/node_modules/expo/package.json")).toBe(
      false,
    );
  });

  it("does not ignore a normal module or a directory merely starting with .bin", () => {
    expect(ignored("/repo/node_modules/expo/index.js")).toBe(false);
    expect(ignored("/repo/node_modules/pkg/bin/tool.js")).toBe(false);
    expect(ignored("/repo/node_modules/pkg/.binary/x.js")).toBe(false);
    expect(ignored("/repo/src/.bin/whatever")).toBe(false);
  });

  it("leaves Metro's existing blockList in place and adds ours after it", () => {
    const existing = /(?:^|\/)(?:__tests__|__mocks__)(?:\/|$)/;
    const combined = withMetroIgnores(existing);

    expect(combined[0]).toBe(existing);
    expect(combined).toHaveLength(1 + METRO_IGNORED_PATHS.length);
  });

  it("accepts an array, undefined, and keeps the flags Metro can combine", () => {
    expect(withMetroIgnores(undefined)).toHaveLength(METRO_IGNORED_PATHS.length);
    expect(withMetroIgnores([/a/, /b/])).toHaveLength(2 + METRO_IGNORED_PATHS.length);
    for (const pattern of [...withMetroIgnores(/default/), ...METRO_IGNORED_PATHS]) {
      expect(pattern.flags).toBe("");
    }
  });
});
