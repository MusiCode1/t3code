import type { RemotePreviewTab } from "@t3tools/contracts/preview";
import { T, useGT } from "gt-react";
import { useState } from "react";

import { MenuItem, MenuSub, MenuSubPopup, MenuSubTrigger } from "~/components/ui/menu";

export interface AttachChromeTabActions {
  readonly list: () => Promise<ReadonlyArray<RemotePreviewTab> | null>;
  readonly attach: (ref: string) => void;
}

export function AttachChromeTabMenu({
  actions,
}: {
  readonly actions: AttachChromeTabActions | undefined;
}) {
  const gt = useGT();
  const [tabs, setTabs] = useState<ReadonlyArray<RemotePreviewTab> | null | undefined>(undefined);
  if (actions === undefined) return null;
  return (
    <MenuSub
      onOpenChange={(open) => {
        if (open) {
          setTabs(undefined);
          void actions.list().then(setTabs);
        }
      }}
    >
      <MenuSubTrigger>
        <T>Attach Chrome tab</T>
      </MenuSubTrigger>
      <MenuSubPopup className="max-w-80">
        {tabs?.length ? (
          tabs.map((tab) => (
            <MenuItem key={tab.ref} onClick={() => actions.attach(tab.ref)}>
              <span className="truncate">{tab.title || gt`Untitled`}</span>
            </MenuItem>
          ))
        ) : (
          <MenuItem disabled>
            {tabs === undefined
              ? gt`Loading…`
              : tabs === null
                ? gt`Could not load tabs`
                : gt`No available tabs`}
          </MenuItem>
        )}
      </MenuSubPopup>
    </MenuSub>
  );
}
