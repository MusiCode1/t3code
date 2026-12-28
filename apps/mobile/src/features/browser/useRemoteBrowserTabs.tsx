import { useAtomValue } from "@effect/atom-react";
import type { MenuAction } from "@react-native-menu/menu";
import { remotePreviewPolicy } from "@t3tools/client-runtime/state/preview";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { RemotePreviewTab, PreviewSessionSnapshot } from "@t3tools/contracts/preview";
import { msg, useGT, useMessages } from "gt-react-native";
import { useState } from "react";

import * as Dialog from "../../components/ui/Dialog";
import { ListActionRow } from "../../components/ui/ListActionRow";
import { Sheet } from "../../components/ui/Sheet";
import { SheetScrollView } from "../../components/ui/SheetScrollView";
import { useEnvironmentServerConfig } from "../../state/entities";
import { previewEnvironment } from "../../state/preview";
import { useAtomCommand } from "../../state/use-atom-command";

export function useRemoteBrowserTabs(
  environmentId: EnvironmentId,
  tab: Pick<PreviewSessionSnapshot, "threadId" | "profileId">,
  onSelectTab: (id: string) => void,
) {
  const capabilities = useEnvironmentServerConfig(environmentId)?.environment.capabilities;
  const [available, setAvailable] = useState<ReadonlyArray<RemotePreviewTab> | null>(null);
  const remoteTabs = useAtomCommand(previewEnvironment.remoteTabs);
  const open = useAtomCommand(previewEnvironment.open);
  const canList = useAtomValue(previewEnvironment.remoteTabs.permissionAtom(environmentId));
  const gt = useGT();
  const m = useMessages();
  const threadId = tab.threadId as ThreadId;
  const policy = remotePreviewPolicy.menu(capabilities, canList, tab.profileId);
  const newTabs = policy.actions.map((id): MenuAction => {
    switch (id) {
      case "default":
        return { id, title: gt`New tab`, image: "plus" };
      case "incognito":
        return { id, title: gt`New incognito tab`, image: "eyeglasses" };
      case "attach":
        return { id, title: gt`Attach Chrome tab`, image: "square.on.square" };
    }
  });

  const openTab = async (choice: Parameters<typeof remotePreviewPolicy.openInput>[1]) => {
    setAvailable(null);
    const result = await open({
      environmentId,
      input: remotePreviewPolicy.openInput(threadId, choice),
    });
    if (result._tag === "Success") onSelectTab(result.value.tabId);
    else Dialog.alert(m(msg("Could not open tab")));
  };
  const onRemoteAction = (id: string) => {
    if (id === "default" || id === "incognito") {
      void openTab({ profileId: id });
    } else if (id === "attach") {
      void remoteTabs({ environmentId, input: { threadId } }).then((result) => {
        if (result._tag === "Failure") Dialog.alert(m(msg("Could not load tabs")));
        else if (!result.value.length) Dialog.alert(m(msg("No available tabs")));
        else setAvailable(result.value);
      });
    } else {
      return false;
    }
    return true;
  };
  const attachSheet = available ? (
    <Sheet title={gt`Attach Chrome tab`} onClose={() => setAvailable(null)}>
      <SheetScrollView>
        {available.map((entry) => (
          <ListActionRow
            key={entry.ref}
            label={entry.title || gt`Untitled`}
            onPress={() => void openTab({ remoteTabRef: entry.ref })}
          />
        ))}
      </SheetScrollView>
    </Sheet>
  ) : null;

  return { newTabs, canClearSiteData: policy.canClearSiteData, onRemoteAction, attachSheet };
}
