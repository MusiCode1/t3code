import type { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { Pressable, Text, View } from "react-native";
import { useGT } from "gt-react-native";
import { useCodexRealtimeVoice } from "./useCodexRealtimeVoice";

export function CodexRealtimeVoiceRow({
  environmentId,
  threadId,
}: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
}) {
  const gt = useGT();
  const voice = useCodexRealtimeVoice(environmentId, threadId);
  const canStart = voice.phase === "idle" || voice.phase === "error";
  const label = canStart ? gt`Start voice` : gt`Stop voice`;
  const status = {
    idle: gt`Codex Live`,
    microphone: gt`Opening microphone`,
    signaling: gt`Waiting for Codex`,
    connecting: gt`SDP received. Connecting audio…`,
    connected: voice.dataOpen ? gt`Audio and events connected` : gt`Audio connected`,
    stopping: gt`Stopping voice`,
    error: {
      microphone: gt`Microphone unavailable`,
      signaling: gt`Voice setup failed`,
      connection: gt`Audio connection failed`,
      provider: gt`Codex voice connection closed`,
      "not-idle": gt`Wait for Codex to finish before starting voice`,
      "not-loaded": gt`Send a text message to load Codex before starting voice`,
    }[voice.failure ?? "signaling"],
  }[voice.phase];

  const disabled = voice.phase === "stopping" || (canStart && !voice.canStart);
  return (
    <View className="flex-row items-center justify-between gap-3 border-b border-separator bg-screen px-4 py-2">
      <Text accessibilityLiveRegion="polite" className="flex-1 text-sm text-foreground">
        {status}
      </Text>
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ disabled }}
        disabled={disabled}
        onPress={() => void (canStart ? voice.start() : voice.stop())}
        className="min-h-11 justify-center rounded-lg border border-separator px-3 active:opacity-70 disabled:opacity-40"
      >
        <Text className="text-sm font-semibold text-foreground">{label}</Text>
      </Pressable>
    </View>
  );
}
