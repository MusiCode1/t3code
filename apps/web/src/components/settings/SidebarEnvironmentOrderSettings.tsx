import { moveEnvironmentInGroupingOrder } from "@t3tools/client-runtime/state/environment-grouping";
import { DEFAULT_UNIFIED_SETTINGS } from "@t3tools/contracts/settings";
import { T, useGT } from "gt-react";
import { ArrowDownIcon, ArrowUpIcon } from "lucide-react";
import { useSidebarEnvironmentOrder } from "../sidebar/useSidebarEnvironments";
import { Button } from "../ui/button";
import { Switch } from "../ui/switch";
import { SettingResetButton, SettingsRow } from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";

export function SidebarEnvironmentOrderSettings({
  enabled,
  onEnabledChange,
}: {
  readonly enabled: boolean;
  readonly onEnabledChange: (enabled: boolean) => void;
}) {
  const gt = useGT();
  const setting = useSearchableSetting();
  const { environments, environmentOrder, orderedEnvironments, setEnvironmentOrder } =
    useSidebarEnvironmentOrder();
  return (
    <>
      <SettingsRow
        {...setting("environment-grouping")}
        devicePreference
        description={<T>Show separate sections when the sidebar is set to all environments.</T>}
        resetAction={
          enabled !== DEFAULT_UNIFIED_SETTINGS.sidebarEnvironmentGroupingEnabled ? (
            <SettingResetButton
              ariaLabel={gt`Reset environment grouping to default`}
              onClick={() =>
                onEnabledChange(DEFAULT_UNIFIED_SETTINGS.sidebarEnvironmentGroupingEnabled)
              }
            />
          ) : null
        }
        control={
          <Switch
            checked={enabled}
            onCheckedChange={onEnabledChange}
            aria-label={gt`Group threads by environment`}
          />
        }
      />
      <SettingsRow
        {...setting("environment-section-order")}
        devicePreference
        resetAction={
          environmentOrder.length > 0 ? (
            <SettingResetButton
              ariaLabel={gt`Reset environment order to default`}
              onClick={() => setEnvironmentOrder([])}
            />
          ) : null
        }
      >
        {orderedEnvironments.length < 2 ? (
          <p className="text-sm text-muted-foreground">
            {gt`Add another environment to change the order.`}
          </p>
        ) : (
          <ul className="flex flex-col gap-1">
            {orderedEnvironments.map(({ environmentId, label }, index) => {
              const move = (direction: "up" | "down") =>
                setEnvironmentOrder(
                  (current) =>
                    moveEnvironmentInGroupingOrder({
                      environments,
                      environmentOrder: current,
                      environmentId,
                      direction,
                    }) ?? current,
                );
              return (
                <li key={environmentId} className="flex items-center gap-1">
                  <bdi className="min-w-0 flex-1 truncate text-sm">{label}</bdi>
                  <Button
                    type="button"
                    variant="ghost-muted"
                    size="icon-sm"
                    aria-label={gt`Move ${{ environment: label }} up`}
                    disabled={index === 0}
                    onClick={() => move("up")}
                  >
                    <ArrowUpIcon aria-hidden />
                  </Button>
                  <Button
                    type="button"
                    variant="ghost-muted"
                    size="icon-sm"
                    aria-label={gt`Move ${{ environment: label }} down`}
                    disabled={index === orderedEnvironments.length - 1}
                    onClick={() => move("down")}
                  >
                    <ArrowDownIcon aria-hidden />
                  </Button>
                </li>
              );
            })}
          </ul>
        )}
      </SettingsRow>
    </>
  );
}
