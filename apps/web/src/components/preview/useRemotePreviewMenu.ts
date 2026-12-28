import { useAtomValue } from "@effect/atom-react";
import { remotePreviewPolicy } from "@t3tools/client-runtime/state/preview";
import { isAtomCommandInterrupted } from "@t3tools/client-runtime/state/runtime";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { useGT } from "gt-react";

import type { OpenPreviewMutation } from "~/browser/openFileInPreview";
import { toastManager } from "~/components/ui/toast";
import { useRightPanelStore } from "~/rightPanelStore";
import { useServerConfigs } from "~/state/entities";
import { previewEnvironment } from "~/state/preview";
import { useAtomCommand } from "~/state/use-atom-command";
import type { AttachChromeTabActions } from "./AttachChromeTabMenu";
import { openPreviewSession } from "./openPreviewSession";

export function useRemotePreviewMenu(
  threadRef: ScopedThreadRef,
  activeProfileId: string,
  openPreview: OpenPreviewMutation,
) {
  const { environmentId, threadId } = threadRef;
  const capabilities = useServerConfigs().get(environmentId)?.environment.capabilities;
  const listRemote = useAtomCommand(previewEnvironment.remoteTabs);
  const canList = useAtomValue(previewEnvironment.remoteTabs.permissionAtom(environmentId));
  const gt = useGT();
  const { actions, canMove, canClearSiteData, profileName } = remotePreviewPolicy.menu(
    capabilities,
    canList,
    activeProfileId,
  );
  const remoteTabs: AttachChromeTabActions = {
    list: async () => {
      const result = await listRemote({ environmentId, input: { threadId } });
      return result._tag === "Success" ? result.value : null;
    },
    attach: (remoteTabRef) => {
      void openPreviewSession({ openPreview, threadRef, remoteTabRef }).then((result) => {
        if (result._tag === "Success")
          useRightPanelStore.getState().openBrowser(threadRef, result.value.tabId);
        else if (!isAtomCommandInterrupted(result))
          toastManager.add({ type: "error", title: gt`Could not attach tab` });
      });
    },
  };
  return {
    canMove,
    canClearSiteData,
    profileName,
    menuActions: actions.includes("attach") ? { remoteTabs } : {},
  };
}
