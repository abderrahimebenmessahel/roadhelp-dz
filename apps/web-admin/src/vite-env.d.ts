/**
 * Vite's client types: the `*?url` import suffix (the self-hosted MapLibre worker) and the app's own
 * environment variables. Without the reference, `import.meta.env` does not exist for TypeScript and
 * the CSP worker import has no type.
 */
/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** Where the API lives. Defaults to the compose stack's `api` service on port 4000. */
  readonly VITE_API_BASE_URL?: string;
  /** Where the launch region's PMTiles archive is served. Defaults to this origin's /tiles. */
  readonly VITE_TILES_URL?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
