import type { ScopedThreadRef } from "@t3tools/contracts/environment";

import { rootNavigationRef, whenRootNavigationReady } from "../../../lib/rootNavigation";
import { selectWorkspaceDetail } from "../../layout/workspace/workspace-detail-selection";
import { requestAssistantVoice, type AssistantMode, type ExternalLaunch } from "./androidAssistant";
import { sameAssistantTarget } from "./assistantTarget";

export function openAssistantThread(
  ref: ScopedThreadRef,
  mode?: AssistantMode,
  external?: ExternalLaunch,
) {
  whenRootNavigationReady(() => {
    if (external && !external.valid()) return external.finish(false);
    if (mode) requestAssistantVoice({ ref, mode, external });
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
