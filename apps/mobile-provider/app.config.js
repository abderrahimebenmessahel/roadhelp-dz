/**
 * App configuration with two build-time switches and NO committed account identifiers.
 *
 * 1. `ROADHELP_DEV_CLEARTEXT=1` (development EAS profile only) permits plain HTTP to a local API.
 *    Production builds leave Android's default (cleartext refused).
 * 2. `EAS_PROJECT_ID` supplies the developer's own Expo EAS project id when a cloud build is wanted.
 *    It is deliberately NOT committed: an EAS project id belongs to the account that owns the build
 *    and should be supplied through the developer's environment or an untracked `.env.local`.
 */

module.exports = ({ config }) => {
  let next = config;
  if (process.env.ROADHELP_DEV_CLEARTEXT === "1") {
    next = {
      ...next,
      plugins: [
        ...(next.plugins ?? []),
        ["expo-build-properties", { android: { usesCleartextTraffic: true } }],
      ],
    };
  }
  const projectId = process.env.EAS_PROJECT_ID;
  if (typeof projectId === "string" && projectId.trim().length > 0) {
    next = {
      ...next,
      extra: {
        ...(next.extra ?? {}),
        eas: { ...(next.extra?.eas ?? {}), projectId: projectId.trim() },
      },
    };
  }
  return next;
};
