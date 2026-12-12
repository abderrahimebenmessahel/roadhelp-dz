/**
 * Metro configuration for the provider app.
 *
 * ONE rule: the workspace packages are TypeScript compiled with NodeNext, so their source imports name
 * `./types.js` while the file on disk is `types.ts`. TypeScript and Vite understand that mapping;
 * Metro does not, and the failure is "Unable to resolve module ./types.js" the moment the app is
 * bundled. The fallback below resolves the original specifier first and retries without `.js` only
 * when that failed, and only for a relative import that came from a workspace package.
 *
 * It is deliberately narrow: an app-local `./foo.js` keeps Metro's normal resolution, and a real
 * `.js` file still wins before the `.ts` fallback.
 */

const path = require("node:path");
const { getDefaultConfig } = require("expo/metro-config");
const { withMetroIgnores } = require("./metro-ignore");

const config = getDefaultConfig(__dirname);

// Never crawl node_modules .bin/.cache trees. The reason is in metro-ignore.js: on Windows, without
// watchman, one EACCES on a `.bin` shim's lstat kills the whole dev server. Metro does not need those
// shims to bundle, and metro-file-map applies this list while pruning directories, before the call.
config.resolver.blockList = withMetroIgnores(config.resolver.blockList);

config.resolver.resolveRequest = (context, moduleName, platform) => {
  try {
    return context.resolveRequest(context, moduleName, platform);
  } catch (error) {
    const fromWorkspacePackage = context.originModulePath.includes(
      `${path.sep}packages${path.sep}`,
    );
    if (fromWorkspacePackage && moduleName.startsWith(".") && moduleName.endsWith(".js")) {
      return context.resolveRequest(context, moduleName.slice(0, -3), platform);
    }
    throw error;
  }
};

module.exports = config;
