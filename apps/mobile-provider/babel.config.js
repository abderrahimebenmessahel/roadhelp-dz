/**
 * Metro's transform.
 *
 * `babel-preset-expo` is Expo's own and is the only preset: adding another (an earliest-target
 * preset, a decorator plugin) would silently change what Hermes accepts, and the failure would be a
 * runtime crash on a device rather than a build error here.
 */

module.exports = { presets: ["babel-preset-expo"] };
