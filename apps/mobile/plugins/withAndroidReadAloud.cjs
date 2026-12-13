const { AndroidConfig, withAndroidManifest } = require("expo/config-plugins");

module.exports = function withAndroidReadAloud(config) {
  config = AndroidConfig.Permissions.withPermissions(config, [
    "android.permission.FOREGROUND_SERVICE",
    "android.permission.FOREGROUND_SERVICE_MEDIA_PLAYBACK",
  ]);
  return withAndroidManifest(config, (result) => {
    const application = AndroidConfig.Manifest.getMainApplicationOrThrow(result.modResults);
    application.service ??= [];
    if (
      !application.service.some(
        (service) =>
          service.$["android:name"] === "expo.modules.audio.service.AudioControlsService",
      )
    ) {
      application.service.push({
        $: {
          "android:name": "expo.modules.audio.service.AudioControlsService",
          "android:exported": "false",
          "android:foregroundServiceType": "mediaPlayback",
        },
        "intent-filter": [
          { action: [{ $: { "android:name": "androidx.media3.session.MediaSessionService" } }] },
        ],
      });
    }
    return result;
  });
};
