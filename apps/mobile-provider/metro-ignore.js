/**
 * Paths Metro's crawler must never enter.
 *
 * WHY THIS EXISTS — the Windows failure it prevents:
 *
 * Without watchman (the normal case on Windows), Metro uses `metro-file-map`'s FallbackWatcher. On
 * startup it walks `node_modules` with the `walker` package and calls `lstat` on every entry. A path
 * such as `node_modules/node-exports-info/node_modules/.bin/semver` made Windows answer EACCES while
 * pnpm was still linking (or antivirus was scanning the freshly written shim), and the whole dev
 * server exited with "EACCES: permission denied, lstat ...".
 *
 * The entry is a package-manager artifact: `.bin` holds executable shims (`semver`, `semver.cmd`,
 * `semver.ps1`) for a package's own dependencies. Metro never resolves a module from `.bin`, so
 * crawling it is pure risk with no benefit. `.cache` is generated output by the same argument.
 *
 * The regexes are tested by BOTH crawler paths Metro uses:
 *   - the node crawler passes a native Windows path (`...\node_modules\pkg\.bin\semver`);
 *   - FallbackWatcher normalizes to `/` before matching.
 * The `[\\/]` character class is therefore deliberate, not redundant.
 *
 * `resolver.blockList` is the right knob: `metro/src/node-haste/DependencyGraph/createFileMap.js`
 * passes it to metro-file-map as `ignorePattern`, and FallbackWatcher's `recReaddir` uses that as
 * `filterDir`, so the directory is pruned BEFORE `lstat` is attempted. It is not merely a resolver
 * exclusion.
 */

/** Directories inside any node_modules that Metro can never need to crawl. */
const METRO_IGNORED_PATHS = Object.freeze([
  /[\\/]node_modules[\\/](?:.*[\\/])?\.bin(?:[\\/]|$)/,
  /[\\/]node_modules[\\/](?:.*[\\/])?\.cache(?:[\\/]|$)/,
  // pnpm keeps transient task locks here. A `start.lock` can exist when Metro starts crawling and be
  // gone a moment later, which crashed FallbackWatcher with ENOENT on 2026-12-13 after a build.
  /[\\/]node_modules[\\/]\.pnpm-task-run-state[^\\/]*(?:[\\/]|$)/,
  // pnpm's conflict folder for hoisted packages that lost a name clash; no resolvable module lives
  // under these (the winner is elsewhere), and they duplicate whole packages.
  /[\\/]node_modules[\\/]\.ignored_[^\\/]*(?:[\\/]|$)/,
]);

/**
 * Add the ignore patterns to Expo's default blockList.
 *
 * Metro combines multiple blockList patterns with one RegExp, and refuses patterns with different
 * flags. Every pattern here has no flags, and so does Expo's default, so the combination is legal.
 */
function withMetroIgnores(blockList) {
  const existing =
    blockList === undefined || blockList === null
      ? []
      : Array.isArray(blockList)
        ? blockList
        : [blockList];
  return [...existing, ...METRO_IGNORED_PATHS];
}

module.exports = { METRO_IGNORED_PATHS, withMetroIgnores };
