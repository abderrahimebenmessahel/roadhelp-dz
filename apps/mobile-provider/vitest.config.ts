/**
 * Unit tests for the provider app.
 *
 * The `node` environment is the default, and that is a decision rather than a default: the app's
 * LOGIC is all plain TypeScript — the offer's deadline, the next step of a job, the location policy,
 * the navigation hand-off's URLs, the keystore use — so it runs in node exactly as it runs on the
 * device. That separation is deliberate: everything with a rule in it lives outside the components,
 * so a test needs neither a device nor a bundler.
 *
 * What is NOT run here: Metro, a simulator, or anything that needs a device. `expo-location` and
 * `expo-secure-store` are injected as fakes at the module boundary (see `src/api/session.test.ts`),
 * so the tests exercise the app's use of them rather than the native module a device would load.
 *
 * WHY THE SCREENS ARE NOT RENDERED, recorded rather than glossed over: React Native's own source is
 * Flow-typed JSX, so `import "react-native"` fails under vitest with "Unexpected token 'typeof'"
 * until a Flow+JSX transform (babel's `babel-preset-expo`) strips it — and bolting that onto vitest
 * (a vite react plugin with the expo preset) breaks vitest's OWN import first, because the plugin's
 * include pattern then swallows `node_modules`. The alternatives are jest + jest-expo (Expo's
 * supported path, another toolchain) or a device. None of them is available here, and the app's
 * logic is not where the uncertainty is — the layout and the RTL flip are, and no amount of node
 * testing would settle those. docs/KNOWN-LIMITS.md records it.
 */

import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "node",
    globals: false,
    include: ["src/**/*.test.{ts,tsx}"],
  },
  resolve: {
    // The same interop Metro uses, so `import { X } from "expo-location"` resolves the way it does on
    // the device rather than the way a bundler written in 2018 would.
    extensions: [".ts", ".tsx", ".js", ".jsx", ".json"],
  },
});
