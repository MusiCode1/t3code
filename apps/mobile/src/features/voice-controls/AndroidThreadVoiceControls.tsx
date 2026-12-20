import { useGT } from "gt-react-native";
import { Pressable, View, type LayoutChangeEvent } from "react-native";
import { AppText, ContentText } from "../../components/ui/AppText";
import { SymbolView, type AppSymbolName } from "../../components/ui/AppSymbol";
import { useThreadVoiceControls, type ThreadVoiceControlsOptions } from "./useThreadVoiceControls";
import type { VoiceControlIntent } from "./core/voiceControls";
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

export function AndroidThreadVoiceControls(
  props: ThreadVoiceControlsOptions & {
    readonly onLayout: (event: LayoutChangeEvent) => void;
    readonly bottomInset: number;
  },
) {
  const gt = useGT();
  const voice = useThreadVoiceControls(props);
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
          : "items-center justify-center rounded-full bg-muted active:opacity-70 disabled:opacity-40"
      }
      style={{ width: control.size, height: control.size }}
    >
      <SymbolView
        name={symbols[control.intent]}
        size={control.size === 56 ? 23 : 36}
        tintColorClassName={control.kind === "danger" ? "text-white" : "text-foreground"}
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
                ? "min-h-11 justify-center rounded-full bg-muted px-4"
                : "min-h-11 justify-center rounded-full px-4 disabled:opacity-40"
            }
          >
            <AppText className="font-semibold">{label}</AppText>
          </Pressable>
        ))}
      </View>
      {voice.mode !== "write" ? (
        <>
          <AppText accessibilityLiveRegion="polite" className="text-center text-sm">
            {voice.status}
            {voice.duration ? ` · ${voice.duration}` : ""}
          </AppText>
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
            <AppText accessibilityLiveRegion="polite" className="text-center text-sm">
              {gt`Floating voice controls need overlay, microphone and notification permissions.`}
            </AppText>
          ) : null}
        </>
      ) : null}
    </View>
  );
}
