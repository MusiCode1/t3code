import { useGT } from "gt-react-native";
import { useCallback, useEffect, useState } from "react";
import { AppState, View } from "react-native";

import { ListActionRow } from "../../../components/ui/ListActionRow";
import {
  addPhoneShareChangedListener,
  androidVoiceOverlay,
  type PhoneSettings,
} from "../io/androidVoiceOverlay";

export function PhoneAccessSettings() {
  const gt = useGT();
  const [settings, setSettings] = useState<PhoneSettings | null>(null);
  const [expanded, setExpanded] = useState(false);
  const update = useCallback((command = "read", value = "") => {
    void androidVoiceOverlay
      ?.phoneSettings?.(command, value)
      .then(setSettings)
      .catch(() => setSettings(null));
  }, []);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Android grants and voice rules can change outside this screen.
  useEffect(() => {
    update();
    const subscription = AppState.addEventListener("change", (state) => {
      if (state === "active") update();
    });
    const listener = addPhoneShareChangedListener(() => update());
    return () => {
      listener?.remove();
      subscription.remove();
    };
  }, [update]);
  if (!settings) return null;
  return (
    <View className="mt-3 overflow-hidden rounded-2xl bg-secondary">
      <ListActionRow
        label={gt`Media and messages`}
        description={gt`Android grants access to all notifications. Select apps below, then share from a thread. Alerts require a voice or chat request. Changing access stops sharing.`}
        onPress={() => update("open")}
      />
      <ListActionRow
        label={gt`Notification access`}
        description={settings.enabled ? gt`Enabled` : gt`Disabled`}
        onPress={() => update("open")}
      />
      {settings.active && <ListActionRow label={gt`Stop sharing`} onPress={() => update("stop")} />}
      {settings.rules.map((rule) => (
        <ListActionRow
          key={rule.id}
          label={rule.text}
          description={`${rule.match === "app" ? gt`App` : rule.match === "person" ? gt`Name` : gt`Chat`} · ${gt`Cancel`}`}
          onPress={() => update("cancel", rule.id)}
        />
      ))}
      <ListActionRow
        label={gt`Group chats and plain text notifications`}
        description={settings.groups ? gt`Enabled` : gt`Disabled`}
        onPress={() => update("groups")}
      />
      <ListActionRow
        label={gt`Message apps`}
        description={String(settings.allowed.length)}
        onPress={() => setExpanded(!expanded)}
      />
      {expanded &&
        settings.apps.map((app) => (
          <ListActionRow
            key={app}
            label={app}
            description={settings.allowed.includes(app) ? gt`Enabled` : gt`Disabled`}
            onPress={() => update("app", app)}
          />
        ))}
    </View>
  );
}
