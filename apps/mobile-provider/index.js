/**
 * The app's entry point.
 *
 * `registerRootComponent` is Expo's own: it attaches the root to the native host and, in development,
 * keeps the Fast Refresh warnings useful. Nothing else belongs in this file — the app's real entry is
 * `App.tsx`, and a root that imports anything else is a root that breaks Fast Refresh.
 */

import { registerRootComponent } from "expo";
import App from "./src/App";

registerRootComponent(App);
