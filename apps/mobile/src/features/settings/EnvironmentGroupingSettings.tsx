import {
  moveEnvironmentInGroupingOrder,
  orderEnvironmentsForGrouping,
} from "@t3tools/client-runtime/state/environment-grouping";
import { useGT } from "gt-react-native";
import { View } from "react-native";

import { AppText } from "../../components/ui/AppText";
import { IconButton } from "../../components/ui/IconButton";
import { ListToggleRow } from "../../components/ui/ListToggleRow";
import { useUiLanguage } from "../../i18n";
import { saveMobilePreferences } from "../../state/preferences";
import { useAtomCommand } from "../../state/use-atom-command";
import { useHomeEnvironmentGrouping } from "../home/home-environment-grouping";
import { SettingsSection } from "./components/SettingsSection";

export function EnvironmentGroupingSettings() {
  const gt = useGT();
  const { direction } = useUiLanguage();
  const { environments, enabled, loaded, grouping, updateGrouping } = useHomeEnvironmentGrouping();
  const save = useAtomCommand(saveMobilePreferences);
  const ordered = orderEnvironmentsForGrouping(environments, grouping.order ?? []);
  return (
    <SettingsSection title={gt`Environment grouping`}>
      <ListToggleRow
        label={gt`Group threads by environment`}
        value={enabled}
        disabled={!loaded}
        onValueChange={(value) => {
          void save({ sidebarEnvironmentGroupingEnabled: value });
        }}
      />
      {ordered.length > 1
        ? ordered.map(({ environmentId, label }, index) => {
            const move = (step: "up" | "down") =>
              updateGrouping((current) => {
                const order = moveEnvironmentInGroupingOrder({
                  environments,
                  environmentOrder: current.order ?? [],
                  environmentId,
                  direction: step,
                });
                return order === null ? {} : { order };
              });
            return (
              <View
                key={environmentId}
                style={{ direction }}
                className="flex-row items-center gap-2 border-t border-border-subtle px-4"
              >
                <AppText
                  className="min-w-0 flex-1"
                  style={{ textAlign: "start", writingDirection: direction }}
                  numberOfLines={1}
                >
                  {label}
                </AppText>
                <IconButton
                  icon="arrow.up"
                  accessibilityLabel={gt`Move ${{ environment: label }} up`}
                  disabled={!loaded || index === 0}
                  onPress={() => move("up")}
                />
                <IconButton
                  icon="arrow.down"
                  accessibilityLabel={gt`Move ${{ environment: label }} down`}
                  disabled={!loaded || index === ordered.length - 1}
                  onPress={() => move("down")}
                />
              </View>
            );
          })
        : null}
    </SettingsSection>
  );
}
