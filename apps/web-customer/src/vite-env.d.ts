/**
 * Vite's client types, which include the `*?url` import suffix the map needs: the MapLibre CSP
 * worker is a URL the app serves, not a blob, so it is imported as `...?url` and handed to
 * `setWorkerUrl`. Without this reference the suffix has no type and the build fails typecheck.
 *
 * The `ImportMetaEnv` / `ImportMeta` declarations below merge with Vite's (interfaces are open), so
 * the app's own variables stay typed and Vite's BASE_URL/MODE/DEV/PROD/SSR come with them.
 */
/// <reference types="vite/client" />

/** Vite's environment variables, typed. */
interface ImportMetaEnv {
  /** Where the API lives. Defaults to the compose stack's `api` service. */
  readonly VITE_API_URL?: string;
  /** Where the launch region's PMTiles archive is served. */
  readonly VITE_TILES_URL?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
