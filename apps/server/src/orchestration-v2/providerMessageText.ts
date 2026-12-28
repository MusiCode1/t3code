import type {
  OrchestrationV2ConversationMessage,
  OrchestrationV2TurnItem,
} from "@t3tools/contracts/orchestrationV2";
import { withMessageSenderNote, withVoicePromptNotes } from "@t3tools/contracts/orchestrationV2";
import { projectComposerContextForProvider } from "@t3tools/shared/composerContextReferences";

export function providerMessageText(
  message:
    | OrchestrationV2ConversationMessage
    | Extract<OrchestrationV2TurnItem, { type: "user_message" }>,
) {
  const text = projectComposerContextForProvider({
    text: message.text,
    records: message.context?.records ?? [],
  });
  return withVoicePromptNotes(message, withMessageSenderNote(message, text));
}
