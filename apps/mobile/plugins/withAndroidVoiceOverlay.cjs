const { AndroidConfig, withAndroidManifest } = require("expo/config-plugins");

module.exports = function withAndroidVoiceOverlay(config) {
  config = AndroidConfig.Permissions.withPermissions(config, [
    "android.permission.SYSTEM_ALERT_WINDOW",
    "android.permission.RECORD_AUDIO",
    "android.permission.POST_NOTIFICATIONS",
    "android.permission.FOREGROUND_SERVICE",
    "android.permission.FOREGROUND_SERVICE_MICROPHONE",
    "android.permission.FOREGROUND_SERVICE_MEDIA_PLAYBACK",
  ]);
  return withAndroidManifest(config, (result) => {
    const application = AndroidConfig.Manifest.getMainApplicationOrThrow(result.modResults);
    const name = "expo.modules.t3voiceoverlay.VoiceOverlayService";
    application.service ??= [];
    if (!application.service.some((service) => service.$["android:name"] === name)) {
      application.service.push({
        $: {
          "android:name": name,
          "android:exported": "false",
          "android:stopWithTask": "true",
          "android:foregroundServiceType": "microphone|mediaPlayback",
        },
      });
    }
    return result;
  });
};
