import type { ScopedThreadRef } from "@t3tools/contracts/environment";

import { rootNavigationRef, whenRootNavigationReady } from "../../../lib/rootNavigation";
import { selectWorkspaceDetail } from "../../layout/workspace/workspace-detail-selection";
import { requestAssistantVoice, type AssistantMode } from "./androidAssistant";
import { sameAssistantTarget } from "./assistantTarget";

export function openAssistantThread(ref: ScopedThreadRef, mode?: AssistantMode) {
  whenRootNavigationReady(() => {
    if (mode) requestAssistantVoice({ ref, mode });
    const current = rootNavigationRef.getCurrentRoute();
    if (
      current?.name === "Thread" &&
      sameAssistantTarget((current.params as ScopedThreadRef | undefined) ?? null, ref)
    ) {
      return;
    }
    rootNavigationRef.dispatch(selectWorkspaceDetail({ name: "Thread", params: ref }));
  });
}
