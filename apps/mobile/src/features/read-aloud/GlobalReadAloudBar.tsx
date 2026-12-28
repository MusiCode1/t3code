import IconPlayerPauseFilled from "@tabler/icons-react-native/IconPlayerPauseFilled";
import IconPlayerPlayFilled from "@tabler/icons-react-native/IconPlayerPlayFilled";
import IconPlayerSkipBackFilled from "@tabler/icons-react-native/IconPlayerSkipBackFilled";
import IconPlayerSkipForwardFilled from "@tabler/icons-react-native/IconPlayerSkipForwardFilled";
import IconVolume from "@tabler/icons-react-native/IconVolume";
import IconX from "@tabler/icons-react-native/IconX";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import { useGT } from "gt-react-native";
import { useEffect, useSyncExternalStore } from "react";
import { Pressable, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppText } from "../../components/ui/AppText";
import { useAndroidControlSizing } from "../../components/ui/useAndroidControlSizing";
import { useUiLanguage } from "../../i18n";
import { useEnvironmentScopeDenied } from "../../state/session";
import { useAppearancePreferences } from "../settings/appearance/AppearancePreferencesProvider";
import { openAssistantThread } from "../voice-controls/assistant/assistantNavigation";
import { useMessagePlayback } from "../voice-controls/useMessagePlayback";
import { voicePanelPalette } from "../voice-controls/voicePanelTheme";
import { useGlobalVoiceInput } from "../voice-input/VoiceInputProvider";
import { activeGlobalReadAloud as reader } from "./globalReadAloud";

type Owner = NonNullable<ReturnType<typeof reader.getSnapshot>>;

export function GlobalReadAloudBar() {
  const active = useSyncExternalStore(reader.subscribe, reader.getSnapshot);
  const background = useSyncExternalStore(reader.subscribe, reader.getBackground);
  const denied = useEnvironmentScopeDenied(
    active?.ref.environmentId ?? null,
    AuthOrchestrationOperateScope,
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- revoke manual playback even when its thread is unmounted
  useEffect(() => {
    if (active && denied) reader.stop(active);
  }, [active, denied]);
  return background && !denied ? <MiniPlayer owner={background} /> : null;
}

function MiniPlayer({ owner }: { owner: Owner }) {
  const gt = useGT();
  const { direction } = useUiLanguage();
  const { themeAppearance } = useAppearancePreferences();
  const palette = voicePanelPalette(themeAppearance === "dark");
  const accent = palette.tones.speak;
  const insets = useSafeAreaInsets();
  const { fabClearance } = useAndroidControlSizing();
  const voice = useGlobalVoiceInput();
  const snapshot = useSyncExternalStore(owner.controls.subscribe, owner.controls.getSnapshot);
  const message = useMessagePlayback(owner.ref);
  const playback = message?.playback ?? snapshot?.state.playback;
  const paused = playback?.requested === false;
  const status = paused
    ? gt`Paused`
    : playback?.waiting
      ? gt`Preparing speech`
      : playback?.currentText ||
        (playback?.count ? gt`Reading aloud` : owner.projectTitle || gt`Read aloud`);
  const invoke = (action: "previous" | "next" | "pause" | "play") => {
    if (reader.getBackground() !== owner) return;
    if (message) message.invoke(action);
    else snapshot?.invoke(action);
  };
  const button = (
    label: string,
    Icon: typeof IconPlayerPlayFilled,
    onPress: () => void,
    enabled = true,
    primary = false,
  ) => (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled: !enabled }}
      disabled={!enabled}
      onPress={onPress}
      className="size-10 items-center justify-center rounded-full active:opacity-70 disabled:opacity-35"
      style={primary ? { backgroundColor: accent.bg } : undefined}
    >
      <Icon size={20} color={primary ? accent.solid : palette.text} />
    </Pressable>
  );
  const pillVisible = !voice.ownerFocused && voice.state.phase !== "idle";
  return (
    <View
      pointerEvents="box-none"
      className="absolute items-center"
      style={{
        left: insets.left + 8,
        right: insets.right + 8,
        bottom: insets.bottom + fabClearance + 16 + (pillVisible ? 48 : 0),
      }}
    >
      <View
        accessibilityRole="toolbar"
        accessibilityLabel={gt`Read aloud`}
        className="w-full max-w-lg flex-row items-center rounded-3xl border border-border p-1.5 shadow-md shadow-black/10"
        style={{ direction, backgroundColor: palette.surface }}
      >
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`${gt`Open conversation`}, ${owner.threadTitle}`}
          className="min-w-0 flex-1 flex-row items-center gap-2 px-2 active:opacity-70"
          onPress={() => openAssistantThread(owner.ref)}
        >
          {paused ? (
            <IconPlayerPauseFilled size={17} color={palette.muted} />
          ) : (
            <IconVolume size={19} color={accent.solid} />
          )}
          <View className="min-w-0 flex-1">
            <AppText
              numberOfLines={1}
              className="text-sm font-semibold"
              style={{ color: palette.text }}
            >
              {owner.threadTitle}
            </AppText>
            <AppText numberOfLines={1} className="text-xs" style={{ color: palette.muted }}>
              {status}
            </AppText>
          </View>
        </Pressable>
        <View className="flex-row items-center" style={{ direction: "ltr" }}>
          {button(
            gt`Previous segment`,
            IconPlayerSkipBackFilled,
            () => invoke("previous"),
            !!playback?.previous,
          )}
          {button(
            paused ? gt`Resume reading` : gt`Pause reading`,
            paused ? IconPlayerPlayFilled : IconPlayerPauseFilled,
            () => invoke(paused ? "play" : "pause"),
            !!playback,
            true,
          )}
          {button(
            gt`Next segment`,
            IconPlayerSkipForwardFilled,
            () => invoke("next"),
            !!playback?.next,
          )}
        </View>
        {button(gt`Stop reading`, IconX, () => reader.stop(owner))}
      </View>
    </View>
  );
}
