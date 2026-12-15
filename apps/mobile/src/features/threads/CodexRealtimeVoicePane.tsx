import type { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { useGT } from "gt-react-native";
import { useRef, useState } from "react";
import { Pressable, ScrollView, View, type ScrollViewInstance } from "react-native";
import { AppText, ContentText } from "../../components/ui/AppText";
import { useCodexRealtimeVoice } from "./useCodexRealtimeVoice";

function VoiceButton({
  label,
  onPress,
  disabled = false,
  expanded,
}: {
  readonly label: string;
  readonly onPress: () => void;
  readonly disabled?: boolean;
  readonly expanded?: boolean;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ disabled, ...(expanded === undefined ? {} : { expanded }) }}
      disabled={disabled}
      onPress={onPress}
      className="min-h-11 justify-center rounded-lg border border-separator px-3 active:opacity-70 disabled:opacity-40"
    >
      <AppText className="text-sm font-semibold">{label}</AppText>
    </Pressable>
  );
}

export function CodexRealtimeVoicePane({
  environmentId,
  threadId,
  approvalPending,
  supportsPrepare,
}: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly approvalPending: boolean;
  readonly supportsPrepare: boolean;
}) {
  const gt = useGT();
  const voice = useCodexRealtimeVoice(environmentId, threadId, supportsPrepare);
  const [collapsed, setCollapsed] = useState(false);
  const captionsScroll = useRef<ScrollViewInstance>(null);
  const followCaptions = useRef(true);
  const active = voice.phase !== "idle" && voice.phase !== "error";
  const expanded = active && !collapsed && !approvalPending;
  const status = {
    idle: gt`Codex Live`,
    microphone: gt`Opening microphone`,
    loading: gt`Loading conversation…`,
    signaling: gt`Waiting for Codex`,
    connecting: gt`Connecting voice audio`,
    connected: voice.muted ? gt`Microphone muted` : gt`Listening`,
    stopping: gt`Stopping voice`,
    error: {
      microphone: gt`Microphone unavailable`,
      signaling: gt`Voice setup failed`,
      connection: gt`Audio connection failed`,
      provider: gt`Codex voice connection closed`,
      unavailable: gt`Voice is unavailable for this thread`,
      "not-idle": gt`Wait for Codex to finish before starting voice`,
      "not-loaded": gt`Codex could not load this thread. Try starting voice again.`,
      "already-started": gt`A voice call is already open for this thread`,
      "runtime-policy": gt`Codex Live requires Approval required mode in this experiment`,
    }[voice.failure ?? "signaling"],
  }[voice.phase];

  return (
    <View className="shrink-0 border-b border-separator bg-screen px-4 py-2">
      <View className="flex-row flex-wrap items-center justify-between gap-2">
        <AppText accessibilityLiveRegion="polite" className="shrink text-sm">
          {status}
        </AppText>
        <View className="flex-row flex-wrap gap-2">
          {active ? (
            <>
              <VoiceButton
                label={expanded ? gt`Hide captions` : gt`Show captions`}
                expanded={expanded}
                disabled={approvalPending}
                onPress={() => setCollapsed(expanded)}
              />
              <VoiceButton
                label={voice.muted ? gt`Unmute microphone` : gt`Mute microphone`}
                onPress={voice.toggleMute}
                disabled={voice.phase !== "connected"}
              />
              <VoiceButton
                label={gt`Stop voice`}
                disabled={voice.phase === "stopping"}
                onPress={() => void voice.stop()}
              />
            </>
          ) : (
            <VoiceButton
              label={gt`Start voice`}
              disabled={!voice.canStart}
              onPress={() => {
                followCaptions.current = true;
                setCollapsed(false);
                void voice.start();
              }}
            />
          )}
        </View>
      </View>
      {expanded && voice.captions.length > 0 ? (
        <ScrollView
          ref={captionsScroll}
          className="mt-2 max-h-40"
          contentContainerClassName="gap-2 pb-1"
          keyboardShouldPersistTaps="handled"
          scrollEventThrottle={32}
          onScroll={({ nativeEvent: { contentOffset, contentSize, layoutMeasurement } }) => {
            followCaptions.current =
              contentOffset.y + layoutMeasurement.height >= contentSize.height - 32;
          }}
          onContentSizeChange={() => {
            if (followCaptions.current) captionsScroll.current?.scrollToEnd({ animated: false });
          }}
        >
          {voice.captions.map((caption) => (
            <View key={caption.id} className="rounded-xl bg-muted px-3 py-2">
              <AppText className="text-start text-xs font-semibold text-muted-foreground">
                {caption.role === "user" ? gt`You` : gt`Codex Live`}
              </AppText>
              <ContentText className="text-sm">{caption.text}</ContentText>
            </View>
          ))}
        </ScrollView>
      ) : null}
    </View>
  );
}
