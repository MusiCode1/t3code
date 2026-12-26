import {
  type OrchestrationV2ConversationMessage,
  type OrchestrationV2TurnItem,
  withMessageSenderNote,
  withReadAloudPromptNote,
} from "@t3tools/contracts";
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
  return withReadAloudPromptNote(message, withMessageSenderNote(message, text));
}
