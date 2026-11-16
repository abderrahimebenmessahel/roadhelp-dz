/**
 * The MapLibre CSP build's types.
 *
 * `maplibre-gl` ships TWO builds with the same API:
 *
 * - `dist/maplibre-gl.js` (the default) creates its tile-parsing worker from a `blob:` URL;
 * - `dist/maplibre-gl-csp.js` creates it from a URL the APPLICATION serves, which is what
 *   `worker-src 'self'` in our CSP allows.
 *
 * Only the default build has a declaration file, so this module is declared here by re-exporting the
 * published types rather than re-declaring 13,000 lines by hand — a second copy would drift on the
 * next version bump and the drift would be invisible until a render failed.
 *
 * The runtime shape matches: the CSP build is a UMD bundle, so a default import binds to the same
 * namespace object the published types describe.
 */
declare module "maplibre-gl/dist/maplibre-gl-csp.js" {
  /**
   * Re-exporting every type and value of the default build is what makes the CSP build a drop-in.
   * The app imports it as `import * as maplibre`, so from ONE declaration `maplibre.Map` is a
   * constructor, `maplibre.StyleSpecification` is a type, and `maplibre.setWorkerUrl` is the worker
   * entry point — a `const` of the namespace's type would give the value but not the type.
   */
  export * from "maplibre-gl";
}
