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
    application.service ??= [];
    for (const [service, type] of [
      ["VoiceOverlayService", "microphone|mediaPlayback"],
      ["VoiceRecordingService", "microphone"],
    ]) {
      const name = `expo.modules.t3voiceoverlay.${service}`;
      if (application.service.some((entry) => entry.$["android:name"] === name)) continue;
      application.service.push({
        $: {
          "android:name": name,
          "android:exported": "false",
          "android:stopWithTask": "true",
          "android:foregroundServiceType": type,
        },
      });
    }
    return result;
  });
};
