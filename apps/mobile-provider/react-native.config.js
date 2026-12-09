/**
 * React Native autolinking override for the Expo package.
 *
 * WHY THIS FILE EXISTS. The app is installed with pnpm's isolated node_modules (the repository
 * default). When Gradle runs from `apps/mobile-provider/android`, Expo's own `react-native.config.js`
 * is loaded through `require-from-string` from the pnpm symlink
 * `apps/mobile-provider/node_modules/expo/react-native.config.js`. That copy cannot resolve
 * `expo-modules-autolinking/exports` — the dependency lives in the symlink's real target under
 * `.pnpm`, not next to the symlink — so loading the config throws, autolinking discards it, and falls
 * back to parsing Expo's `android/build.gradle`. That file's namespace is `expo.core`, while the class
 * is `expo.modules.ExpoModulesPackage`, so the generated PackageList imports a class that does not
 * exist and the Gradle build fails.
 *
 * From the app root the same config resolves correctly, which is why prebuild and Expo Doctor are
 * green and only the cloud build (Gradle's working directory is `android/`) failed. This project
 * config supplies the same import Expo's config would, without changing the install layout; the
 * project config is loaded from the app directory and does not need pnpm resolution.
 *
 * `scripts/device/doctor.ps1` runs the exact Gradle command from a prebuilt `android/` and fails if
 * this stops matching an existing class. Keep it in step with the Expo SDK; it is SDK 52's class.
 */

module.exports = {
  dependencies: {
    expo: {
      platforms: {
        ios: {},
        android: {
          packageImportPath: "import expo.modules.ExpoModulesPackage;",
          packageInstance: "new ExpoModulesPackage()",
        },
      },
    },
  },
};
