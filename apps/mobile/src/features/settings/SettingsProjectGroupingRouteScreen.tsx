import {
  moveEnvironmentInGroupingOrder,
  orderEnvironmentsForGrouping,
} from "@t3tools/client-runtime/state/environment-grouping";
import { Platform, View } from "react-native";

import { useUiLanguage } from "../../i18n";
import { AppText } from "../../components/ui/AppText";
import { IconButton } from "../../components/ui/IconButton";
import { ListToggleRow } from "../../components/ui/ListToggleRow";
import { useHomeEnvironmentGrouping } from "../home/home-environment-grouping";
import { SettingsScreen } from "./components/SettingsScreen";
import { msg, useGT, useMessages } from "gt-react-native";
import { ScreenScrollView as ScrollView } from "../../components/ui/ScreenScrollView";
import { useAtomValue } from "@effect/atom-react";
import type { SidebarProjectGroupingMode } from "@t3tools/contracts/settings";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { ListChoiceRow as SettingsChoiceRow } from "../../components/ui/ListChoiceRow";
import { mobilePreferencesAtom } from "../../state/preferences";
import {
  mobileProjectGroupingModePatch,
  resolveMobileProjectGroupingSettings,
} from "../../state/project-grouping";
import { saveMobilePreferences } from "../../state/preferences";
import { useAtomCommand } from "../../state/use-atom-command";

import { SettingsSection } from "./components/SettingsSection";
import { LanguageSettingsSection } from "./SettingsLanguageRouteScreen";
import { NewThreadSettingsSection, WorkingSectionSettings } from "./ThreadSettingsSections";

const GROUPING_OPTIONS: ReadonlyArray<{
  readonly mode: SidebarProjectGroupingMode;
  readonly label: string;
  readonly description: string;
}> = [
  {
    mode: "repository",
    label: msg("Group by repository"),
    description: msg("Matching repositories appear as one project."),
  },
  {
    mode: "repository_path",
    label: msg("Group by repository path"),
    description: msg("Keep monorepo paths separate."),
  },
  {
    mode: "separate",
    label: msg("Keep separate"),
    description: msg("Show every workspace as its own project."),
  },
];

export function SettingsProjectGroupingRouteScreen() {
  const gt = useGT();
  const m = useMessages();
  const insets = useSafeAreaInsets();
  const preferencesResult = useAtomValue(mobilePreferencesAtom);
  const savePreferences = useAtomCommand(saveMobilePreferences);
  const preferencesReady = AsyncResult.isSuccess(preferencesResult) && !preferencesResult.waiting;
  const selectedMode = AsyncResult.isSuccess(preferencesResult)
    ? resolveMobileProjectGroupingSettings(preferencesResult.value).sidebarProjectGroupingMode
    : null;

  return (
    <SettingsScreen title={gt`General`}>
      <ScrollView
        contentInsetAdjustmentBehavior="automatic"
        showsVerticalScrollIndicator={false}
        className="flex-1"
        contentContainerClassName="gap-3 px-5 pt-4"
        contentContainerStyle={{ paddingBottom: Math.max(insets.bottom, 18) + 18 }}
      >
        <LanguageSettingsSection />
        <SettingsSection title={gt`Project grouping`}>
          {GROUPING_OPTIONS.map((option, index) => (
            <SettingsChoiceRow
              key={option.mode}
              label={m(option.label)}
              description={m(option.description)}
              selected={selectedMode === option.mode}
              separated={index > 0}
              disabled={!preferencesReady}
              onPress={() => {
                void savePreferences(mobileProjectGroupingModePatch(option.mode));
              }}
            />
          ))}
        </SettingsSection>
        {Platform.OS === "android" ? <EnvironmentGroupingSettings /> : null}
        <WorkingSectionSettings />
        <NewThreadSettingsSection />
      </ScrollView>
    </SettingsScreen>
  );
}

function EnvironmentGroupingSettings() {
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
