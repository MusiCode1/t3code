import { useAtomValue } from "@effect/atom-react";
import { remotePreviewPolicy } from "@t3tools/client-runtime/state/preview";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { PreviewSessionSnapshot } from "@t3tools/contracts/preview";
import { msg } from "gt-i18n";

import { m as resolveNow, useMessages } from "../../i18n/messages.ts";
import { previewEnvironment } from "../../state/preview.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { serverEnvironment } from "../../state/server.ts";
import type { MenuItem } from "../../ui/MenuButton.tsx";
import { alert, chooseOption } from "../../ui/uikit.ts";

const TITLES = {
  default: msg("New tab"),
  incognito: msg("New incognito tab"),
  attach: msg("Attach Chrome tab"),
};

export function useRemoteBrowserTabs(
  environmentId: EnvironmentId,
  tab: Pick<PreviewSessionSnapshot, "threadId" | "profileId">,
  onSelectTab: (id: string) => void,
) {
  const m = useMessages();
  const capabilities = useAtomValue(serverEnvironment.configValueAtom(environmentId))?.environment
    .capabilities;
  const canList = useAtomValue(previewEnvironment.remoteTabs.permissionAtom(environmentId));
  const threadId = tab.threadId as ThreadId;
  const policy = remotePreviewPolicy.menu(capabilities, canList, tab.profileId);
  const newTabs = policy.actions.map((id): MenuItem => ({
    group: "",
    id,
    title: m(TITLES[id]),
    on: false,
  }));

  const openTab = async (action: (typeof policy.actions)[number]) => {
    let remoteTabRef: string | undefined;
    if (action === "attach") {
      const tabs = await runAtomCommand(appAtomRegistry, previewEnvironment.remoteTabs, {
        environmentId,
        input: { threadId },
      });
      if (tabs._tag === "Failure") return alert(resolveNow(msg("Could not load tabs")), "");
      if (!tabs.value.length) return alert(resolveNow(msg("No available tabs")), "");
      const index = await chooseOption(
        resolveNow(msg("Attach Chrome tab")),
        tabs.value.map((entry) => ({
          title: entry.title || resolveNow(msg("Untitled")),
          selected: false,
        })),
      );
      remoteTabRef = tabs.value[index]?.ref;
      if (!remoteTabRef) return;
    }
    const result = await runAtomCommand(appAtomRegistry, previewEnvironment.open, {
      environmentId,
      input: remotePreviewPolicy.openInput(
        threadId,
        remoteTabRef ? { remoteTabRef } : { profileId: action },
      ),
    });
    if (result._tag === "Success") onSelectTab(result.value.tabId);
    else alert(resolveNow(msg("Could not open tab")), "");
  };
  const onRemoteAction = (id: string) => {
    const action = policy.actions.find((entry) => entry === id);
    if (action === undefined) return false;
    void openTab(action);
    return true;
  };
  return { newTabs, canClearSiteData: policy.canClearSiteData, onRemoteAction };
}
