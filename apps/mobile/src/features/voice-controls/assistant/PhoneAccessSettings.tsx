import { part, plural, useGT } from "gt-react-native";
import { useCallback, useEffect, useState } from "react";
import { AppState } from "react-native";

import { ListRow } from "../../../components/ui/ListRow";
import { SettingsSection } from "../../settings/components/SettingsSection";
import { SettingsSwitchRow } from "../../settings/components/SettingsSwitchRow";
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
  const count = settings.allowed.length;
  return (
    <SettingsSection
      separated
      title={gt`Media and messages`}
      footer={gt`Android grants access to all notifications. Sharing from a thread includes only selected apps. Spoken alerts are by request only. Changing access stops sharing.`}
    >
      <ListRow
        label={gt`Notification access`}
        description={settings.enabled ? gt`Enabled` : gt`Disabled`}
        onPress={() => update("open")}
      />
      {settings.active && <ListActionRow label={gt`Stop sharing`} onPress={() => update("stop")} />}
      {settings.rules.map((rule) => (
        <ListActionRow
          key={rule.id}
          label={rule.match === "app" ? (settings.labels?.[rule.text] ?? rule.text) : rule.text}
          description={gt`Cancel alert`}
          detail={rule.match === "app" ? gt`App` : rule.match === "person" ? gt`Sender` : gt`Chat`}
          onPress={() => update("cancel", rule.id)}
        />
      ))}
      <SettingsSwitchRow
        label={gt`Group chats and plain text notifications`}
        value={settings.groups}
        onValueChange={() => update("groups")}
      />
      <ListRow
        expanded={expanded}
        label={gt`Message apps`}
        description={gt`${plural(
          { count },
          {
            one: part`${{ count }} selected`,
            other: part`${{ count }} selected`,
          },
        )}`}
        onPress={() => setExpanded(!expanded)}
      />
      {expanded &&
        settings.apps.map((app) => (
          <SettingsSwitchRow
            key={app}
            label={settings.labels?.[app] ?? app}
            value={settings.allowed.includes(app)}
            onValueChange={() => update("app", app)}
          />
        ))}
    </SettingsSection>
  );
}
