/**
 * Metro's asset imports. A `.wav` import is a numeric asset id at runtime, not a URL: expo-audio
 * accepts that id directly. The declaration exists so the app can use an ES import instead of
 * `require()`, which the lint configuration forbids.
 */
declare module "*.wav" {
  const asset: number;
  export default asset;
}
