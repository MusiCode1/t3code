import { AppRegistry } from "react-native";
import { androidVoiceOverlay } from "./androidVoiceOverlay";

const overlay = androidVoiceOverlay;
if (overlay?.awaitAssistantPanelDismissal) {
  AppRegistry.registerHeadlessTask(
    "T3VoiceAssistantPanel",
    () =>
      async ({ panelId }: { readonly panelId: string }) => {
        await overlay.awaitAssistantPanelDismissal?.(panelId);
      },
  );
}
