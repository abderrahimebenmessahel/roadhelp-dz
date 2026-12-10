/**
 * Jest, for the ONE thing vitest cannot render: a React Native screen.
 *
 * React Native ships Flow-typed JSX; vitest's esbuild cannot parse it, so the app's logic tests stay
 * on vitest/node and the rendered-screen tests use React Native's own Jest preset. The pnpm layout is
 * handled by the transformIgnorePatterns below: a path such as
 * `node_modules/.pnpm/react-native@0.76.9.../node_modules/react-native/...` must be transformed, while
 * prebuilt CJS packages are left alone.
 *
 * testMatch is deliberately narrow (`*.render.spec.tsx`): vitest owns `*.test.ts(x)`.
 */

module.exports = {
  preset: "react-native",
  rootDir: __dirname,
  testMatch: ["<rootDir>/src/**/*.render.spec.tsx"],
  moduleNameMapper: {
    // The workspace packages are TypeScript with NodeNext imports (`./types.js`), which Metro and
    // Vite map to the .ts source. Jest needs the same mapping for its renderer test.
    "^(\\.{1,2}/.*)\\.js$": "$1",
    // Metro turns an audio import into an asset id; Jest returns the same number.
    "\\.wav$": "<rootDir>/src/test/assetMock.ts",
  },
  transformIgnorePatterns: [
    "node_modules/(?!(\\.pnpm/(?:(?:jest-)?react-native|@react-native(?:-community)?)[^/]*/|(?:jest-)?react-native/|@react-native(?:-community)?/))",
  ],
};
