import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { View } from "react-native";
import { msg, useMessages } from "gt-react-native";
import { textDirection } from "@t3tools/shared/textDirection";
import { startsWithRtlLetter } from "@t3tools/client-runtime/markdown-direction";
import { AppText as Text, ContentText } from "../../components/ui/AppText";
import { cn } from "../../lib/cn";
import { activeGlobalReadAloud } from "../read-aloud/globalReadAloud";
import { readAloudController } from "../read-aloud/playback";

export function stopFeedPlayback() {
  if (!activeGlobalReadAloud.getSnapshot()?.readingMessage()) readAloudController.stop();
}

export function VoiceHandoff() {
  const m = useMessages();
  return (
    <Text className="mb-1 pe-1 font-t3-medium text-2xs text-foreground-muted">
      {m(msg("Voice request"))}
    </Text>
  );
}

export function LiveMessage({ text, isUser }: { readonly text: string; readonly isUser: boolean }) {
  const m = useMessages();
  // Same word-vote rule as the web composer, so a Hebrew line led by an English term stays RTL.
  const direction = textDirection(text);
  // Android's Text resolves paragraph direction from the first strong letter; a leading
  // mark makes it follow the vote, as markdownWithNativeDirections does for Markdown.
  const directionMark =
    direction && (direction === "rtl") !== startsWithRtlLetter(text)
      ? direction === "rtl"
        ? "\u200f"
        : "\u200e"
      : "";
  return (
    <View className={cn("mb-2 gap-1 px-2", isUser && "items-end")}>
      <Text className="text-start text-2xs font-t3-medium text-foreground-muted">
        {isUser ? m(msg("You · Live")) : m(msg("Live"))}
      </Text>
      <ContentText
        className="text-sm"
        style={direction ? { direction, writingDirection: direction } : undefined}
      >
        {directionMark + text}
      </ContentText>
    </View>
  );
}

export interface FeedReadAloud {
  readonly id: string;
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId | undefined;
  readonly markdown: string;
  readonly readable: boolean;
}
