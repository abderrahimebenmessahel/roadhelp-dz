/**
 * The application's own injection tokens.
 *
 * They live here rather than in `app.module.ts` for a reason a build caught: `app.module.ts` imports
 * `DispatchModule`, whose providers inject `PG_POOL`. Importing that token back from the module
 * creates a module cycle, and in ESM a cycle means a `ReferenceError: Cannot access 'PG_POOL' before
 * initialization` at boot — the API dies before it opens a port, and only when the *other* module is
 * imported first. A tokens file has no imports of its own, so nothing can cycle through it.
 *
 * `app.module.ts` re-exports nothing: these names are the only ones, and a re-export would recreate
 * the cycle through a different door.
 */

/** The token the environment schema's parsed configuration is provided under. */
export const ENV_TOKEN = "ENV";

/** The pool token, so a test can inject a pool pointed at its own container. */
export const PG_POOL = "PG_POOL";
