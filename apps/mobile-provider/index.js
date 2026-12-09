/**
 * The app's entry point.
 *
 * `registerRootComponent` is Expo's own: it attaches the root to the native host and, in development,
 * keeps the Fast Refresh warnings useful.
 *
 * The ONE side-effect import is the background-location task: `TaskManager.defineTask` must run in
 * global scope before the OS can wake the app for a fix, and this file is evaluated before the root
 * component on both a cold start and a headless wake. Importing it from `App.tsx` would also work in
 * development, but it would tie a native registration to a component module.
 */

import "./src/tracking/background";
import { registerRootComponent } from "expo";
// NAMED import: App.tsx exports `export function App`, not a default. A default import is undefined
// at runtime and `registerRootComponent(undefined)` crashes in withDevTools reading displayName.
import { App } from "./src/App";

registerRootComponent(App);
