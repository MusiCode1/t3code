const { withAppBuildGradle, withMainActivity } = require("expo/config-plugins");

module.exports = function withBluetoothSpike(config) {
  config = withAppBuildGradle(config, (nextConfig) => {
    const gradle = nextConfig.modResults;
    const entry = /^([ \t]*)entryFile = .*resolveAppEntry.*$/m;
    const dependencies = /^dependencies \{$/m;
    if (
      gradle.language !== "groovy" ||
      !entry.test(gradle.contents) ||
      !dependencies.test(gradle.contents)
    ) {
      throw new Error("Bluetooth spike: Expo Android Gradle template changed.");
    }
    gradle.contents = gradle.contents
      .replace(entry, '$1entryFile = new File(projectRoot, "src/bluetooth-spike/index.tsx")')
      .replace(dependencies, "dependencies {\n    implementation project(':expo-audio')");
    return nextConfig;
  });

  return withMainActivity(config, (nextConfig) => {
    const activity = nextConfig.modResults;
    const declaration = "class MainActivity : ReactActivity() {";
    if (activity.language !== "kt" || !activity.contents.includes(declaration)) {
      throw new Error("Bluetooth spike: Expo MainActivity template changed.");
    }
    activity.contents = activity.contents.replace(
      declaration,
      `${declaration}
  override fun dispatchKeyEvent(event: android.view.KeyEvent): Boolean {
    expo.modules.audio.BluetoothSpikeLog.activityKey(this, event)
    return super.dispatchKeyEvent(event)
  }
`,
    );
    return nextConfig;
  });
};
