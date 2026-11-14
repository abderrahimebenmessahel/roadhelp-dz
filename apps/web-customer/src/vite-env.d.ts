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
