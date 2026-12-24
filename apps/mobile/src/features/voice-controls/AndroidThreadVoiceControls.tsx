import { useGT } from "gt-react-native";
import { useEffect, useState } from "react";
import { Linking, Pressable, View, type LayoutChangeEvent } from "react-native";
import { AppText, ContentText } from "../../components/ui/AppText";
import { SymbolView, type AppSymbolName } from "../../components/ui/AppSymbol";
import { useControlTheme } from "../../components/ui/useControlTheme";
import { useThreadVoiceControls, type ThreadVoiceControlsOptions } from "./useThreadVoiceControls";
import { formatLiveDuration, type VoiceControlIntent } from "./core/voiceControls";
import { useAssistantPin, saveAssistantPin } from "./assistant/androidAssistant";
import { sameAssistantTarget } from "./assistant/assistantTarget";
import { SavedRecordingCard } from "./SavedRecordingCard";
import { liveClockNow } from "./io/androidVoiceOverlay";
export type { VoiceMode } from "./core/voiceControls";

const symbols: Record<VoiceControlIntent, AppSymbolName> = {
  liveStart: "play.fill",
  liveEnd: "xmark.circle",
  cancelLive: "xmark.circle",
  mute: "mic",
  unmute: "slash.circle",
  record: "mic",
  sendRecording: "arrow.up.circle",
  sendingRecording: "ellipsis.circle",
  openingMicrophone: "ellipsis.circle",
  cancelRecording: "xmark.circle",
  previous: "arrow.left",
  pause: "pause.fill",
  resumeReading: "play.fill",
  next: "arrow.right",
  stopPlayback: "stop.fill",
};

function LiveDuration({ startedAtMs }: { readonly startedAtMs: number }) {
  const [nowMs, setNowMs] = useState(liveClockNow);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- refresh the visible label from the call clock
  useEffect(() => {
    const timer = setInterval(() => setNowMs(liveClockNow()), 1000);
    return () => clearInterval(timer);
  }, []);
  return <AppText className="text-sm">{`· ${formatLiveDuration(startedAtMs, nowMs)}`}</AppText>;
}

export function AndroidThreadVoiceControls(
  props: ThreadVoiceControlsOptions & {
    readonly onLayout: (event: LayoutChangeEvent) => void;
    readonly bottomInset: number;
  },
) {
  const gt = useGT();
  const { colors } = useControlTheme();
  const voice = useThreadVoiceControls(props);
  const assistantPin = useAssistantPin();
  const pinned = sameAssistantTarget(assistantPin, props.threadRef);
  const modes = [
    { mode: "write", label: gt`Write` },
    ...(props.canRead || voice.mode === "read"
      ? [{ mode: "read", label: gt`Read aloud` } as const]
      : []),
    ...(props.canLive || voice.mode === "live"
      ? [{ mode: "live", label: gt`Codex Live` } as const]
      : []),
  ] as const;
  const playback = voice.buttons.filter(
    (button) => button.size === 56 && button.action !== "cancelRecording",
  );
  const primary = voice.buttons.filter((button) => !playback.includes(button));
  if (modes.length === 1) return null;
  const renderButton = (control: (typeof voice.buttons)[number]) => (
    <Pressable
      key={control.action}
      accessibilityRole="button"
      accessibilityLabel={control.label}
      accessibilityState={{ disabled: !control.enabled }}
      disabled={!control.enabled}
      onPress={() => voice.run(control.action)}
      className={
        control.kind === "danger"
          ? "items-center justify-center rounded-full bg-red-600 active:opacity-70 disabled:opacity-40"
          : "items-center justify-center rounded-full border border-secondary-border bg-secondary active:opacity-70 disabled:opacity-40"
      }
      style={{ width: control.size, height: control.size }}
    >
      <SymbolView
        name={symbols[control.intent]}
        size={control.size === 56 ? 23 : 36}
        tintColor={control.kind === "danger" ? "#ffffff" : colors["--color-secondary-foreground"]}
      />
    </Pressable>
  );
  return (
    <View
      onLayout={props.onLayout}
      className="shrink-0 gap-2 bg-screen px-3 pt-1"
      style={voice.mode === "write" ? undefined : { paddingBottom: props.bottomInset + 8 }}
    >
      <View className="flex-row flex-wrap justify-center gap-1">
        {modes.map(({ mode, label }) => (
          <Pressable
            key={mode}
            accessibilityRole="tab"
            accessibilityState={{ selected: voice.mode === mode, disabled: !voice.canSelect(mode) }}
            disabled={!voice.canSelect(mode)}
            onPress={() => voice.select(mode)}
            className={
              voice.mode === mode
                ? "min-h-11 justify-center rounded-full bg-secondary px-4"
                : "min-h-11 justify-center rounded-full px-4 disabled:opacity-40"
            }
          >
            <AppText className="font-semibold">{label}</AppText>
          </Pressable>
        ))}
      </View>
      {voice.overlayAvailable && props.canOperate && props.connected ? (
        <Pressable
          accessibilityRole="button"
          className="min-h-12 items-center justify-center"
          onPress={() => void saveAssistantPin(pinned ? null : props.threadRef)}
        >
          <AppText className="text-sm">
            {pinned ? gt`Unpin from assistant` : gt`Pin to assistant`}
          </AppText>
        </Pressable>
      ) : null}
      {voice.saved ? <SavedRecordingCard key={voice.saved.recording.id} {...voice.saved} /> : null}
      {voice.mode !== "write" ? (
        <>
          <View className="flex-row flex-wrap justify-center gap-x-1">
            <AppText accessibilityLiveRegion="polite" className="text-center text-sm">
              {voice.status}
            </AppText>
            {voice.liveStartedAtMs === undefined ? null : (
              <LiveDuration key={voice.liveStartedAtMs} startedAtMs={voice.liveStartedAtMs} />
            )}
          </View>
          {voice.caption && !props.pendingRequest ? (
            <ContentText className="text-center text-sm" numberOfLines={2}>
              {voice.caption}
            </ContentText>
          ) : null}
          {playback.length > 0 ? (
            <View className="flex-row justify-center gap-2" style={{ direction: "ltr" }}>
              {playback.map(renderButton)}
            </View>
          ) : null}
          <View className="flex-row flex-wrap items-center justify-center gap-3">
            {primary.map(renderButton)}
          </View>
          {voice.overlayAvailable ? (
            <Pressable
              accessibilityRole="button"
              disabled={voice.overlayPending}
              onPress={voice.floating ? voice.end : () => void voice.beginOverlay()}
              className="min-h-11 items-center justify-center rounded-lg border border-separator px-3"
            >
              <AppText className="text-center text-sm">
                {voice.floating ? gt`End voice controls` : gt`Show over other apps`}
              </AppText>
            </Pressable>
          ) : null}
          {voice.overlayError ? (
            <View className="gap-1">
              <AppText accessibilityLiveRegion="polite" className="text-center text-sm">
                {
                  {
                    "overlay-permission": gt`Allow display over other apps to use floating controls.`,
                    "microphone-permission": gt`Allow microphone access for floating voice calls or recording.`,
                    "notifications-permission": gt`Allow notifications in Android settings to use floating controls.`,
                    unavailable: gt`Could not open floating controls.`,
                  }[voice.overlayError]
                }{" "}
                {gt`You can continue in this conversation.`}
              </AppText>
              {voice.overlayError === "notifications-permission" ||
              voice.overlayError === "microphone-permission" ? (
                <Pressable
                  accessibilityRole="button"
                  className="min-h-12 items-center justify-center"
                  onPress={() => void Linking.openSettings().catch(() => undefined)}
                >
                  <AppText className="text-sm font-semibold">{gt`Open settings`}</AppText>
                </Pressable>
              ) : null}
            </View>
          ) : null}
        </>
      ) : null}
    </View>
  );
}
