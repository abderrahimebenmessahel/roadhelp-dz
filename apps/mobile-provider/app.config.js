/**
 * App configuration, with ONE build-profile switch: cleartext HTTP.
 *
 * The provider app talks to a development API on the owner's LAN over plain HTTP. Android 9+ refuses
 * cleartext unless the native manifest allows it, and the manifest is fixed at BUILD time. So the
 * flag is an environment variable that only the `development` EAS profile sets
 * (`ROADHELP_DEV_CLEARTEXT=1` in `eas.json`); the production profile does not, and a production APK
 * therefore keeps Android's default (cleartext refused). It is never a runtime toggle.
 */

module.exports = ({ config }) => {
  if (process.env.ROADHELP_DEV_CLEARTEXT !== "1") return config;
  return {
    ...config,
    plugins: [
      ...(config.plugins ?? []),
      ["expo-build-properties", { android: { usesCleartextTraffic: true } }],
    ],
  };
};
