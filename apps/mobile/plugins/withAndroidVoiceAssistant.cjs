const { AndroidConfig, withAndroidManifest } = require("expo/config-plugins");

module.exports = function withAndroidVoiceAssistant(config) {
  return withAndroidManifest(config, (result) => {
    const mainActivity = AndroidConfig.Manifest.getMainActivityOrThrow(result.modResults);
    // Let React Native update text metrics without unmounting the active voice controller.
    const changes = mainActivity.$["android:configChanges"]?.split("|") ?? [];
    mainActivity.$["android:configChanges"] = [...new Set([...changes, "fontScale"])].join("|");

    const application = AndroidConfig.Manifest.getMainApplicationOrThrow(result.modResults);
    const name = "expo.modules.t3voiceoverlay.VoiceAssistantActivity";
    application.activity ??= [];
    if (!application.activity.some((activity) => activity.$["android:name"] === name)) {
      application.activity.push({
        $: {
          "android:name": name,
          "android:exported": "true",
          "android:excludeFromRecents": "true",
          "android:taskAffinity": "",
          "android:launchMode": "singleTop",
          "android:theme": "@android:style/Theme.Translucent.NoTitleBar",
        },
      });
    }
    const assistant = application.activity.find((activity) => activity.$["android:name"] === name);
    assistant["intent-filter"] ??= [];
    for (const action of ["android.intent.action.ASSIST", "android.intent.action.VOICE_COMMAND"]) {
      const existing = assistant["intent-filter"].find((filter) =>
        filter.action?.some((entry) => entry.$["android:name"] === action),
      );
      const filter = existing ?? { action: [{ $: { "android:name": action } }] };
      filter.category ??= [];
      if (
        !filter.category.some(
          (entry) => entry.$["android:name"] === "android.intent.category.DEFAULT",
        )
      ) {
        filter.category.push({ $: { "android:name": "android.intent.category.DEFAULT" } });
      }
      if (!existing) assistant["intent-filter"].push(filter);
    }
    if (
      !assistant["intent-filter"].some((filter) =>
        filter.action?.some((entry) => entry.$["android:name"] === "android.intent.action.SEND"),
      )
    ) {
      assistant["intent-filter"].push({
        $: { "android:label": "@string/t3_assistant_target" },
        action: [{ $: { "android:name": "android.intent.action.SEND" } }],
        category: [{ $: { "android:name": "android.intent.category.DEFAULT" } }],
        data: [{ $: { "android:mimeType": "audio/wav" } }],
      });
    }
    const panelName = "expo.modules.t3voiceoverlay.VoiceAssistantPanelActivity";
    if (!application.activity.some((activity) => activity.$["android:name"] === panelName)) {
      application.activity.push({
        $: {
          "android:name": panelName,
          "android:exported": "false",
          "android:excludeFromRecents": "true",
          "android:taskAffinity": "",
          "android:theme": "@android:style/Theme.Translucent.NoTitleBar",
        },
      });
    }
    const returnName = "expo.modules.t3voiceoverlay.VoiceOverlayReturnActivity";
    if (!application.activity.some((activity) => activity.$["android:name"] === returnName)) {
      application.activity.push({
        $: {
          "android:name": returnName,
          "android:exported": "false",
          "android:excludeFromRecents": "true",
          "android:taskAffinity": "",
          "android:theme": "@android:style/Theme.Translucent.NoTitleBar",
        },
      });
    }
    return result;
  });
};
