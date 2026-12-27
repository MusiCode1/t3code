import { useEnvironmentServerConfig } from "../../../state/entities";
import { useNavigation } from "@react-navigation/native";
import { DEFAULT_RUNTIME_MODE, type ModelSelection } from "@t3tools/contracts";
import { ThemedSwitch } from "../../../components/ui/ThemedSwitch";
import { ListRowLayout } from "../../../components/ui/ListRowLayout";
import { buildModelOptions, groupByProvider, serverConfigForCwd } from "../../../lib/modelOptions";
import { ThreadSettingsPickerScreen } from "../../threads/ThreadSettingsSheet";
import { assistantModelKey, availableAssistantModel } from "./createAssistantThread";
import { useAtomValue } from "@effect/atom-react";
import { useGT } from "gt-react-native";
import { useState } from "react";
import { AppText } from "../../../components/ui/AppText";
import { ListActionRow } from "../../../components/ui/ListActionRow";
import { mobilePreferencesAtom, saveMobilePreferences } from "../../../state/preferences";
import { environmentProjects } from "../../../state/projects";
import { useAtomCommand } from "../../../state/use-atom-command";
import { View } from "react-native";

export function AssistantLaunchSettings({ hasProject }: { readonly hasProject: boolean }) {
  const gt = useGT();
  const model = useAssistantModel();
  const navigation = useNavigation();
  const savePreferences = useAtomCommand(saveMobilePreferences);
  return (
    <>
      <View className="h-px bg-separator" />
      <ListRowLayout
        label={gt`Allow external microphone activation`}
        description={gt`Any app on this phone can start recording or Live through T3 when enabled.`}
        accessory={
          <ThemedSwitch
            accessibilityLabel={gt`Allow external microphone activation`}
            value={model.settings?.assistantExternal === true}
            onValueChange={(assistantExternal) => void savePreferences({ assistantExternal })}
          />
        }
      />
      <ListActionRow
        label={gt`Default launch mode`}
        description={model.settings?.assistantDefault === "live" ? gt`Live` : gt`Recording`}
        onPress={() =>
          void savePreferences({
            assistantDefault: model.settings?.assistantDefault === "live" ? "record" : "live",
          })
        }
      />
      {hasProject ? (
        <>
          <ListActionRow
            label={gt`Assistant model`}
            disabled={!model.config}
            description={
              model.selected
                ? model.selected.instanceId + " · " + model.selected.model
                : model.stored && model.config
                  ? gt`Model unavailable. Using the project default.`
                  : gt`Project default`
            }
            onPress={() => navigation.navigate("AssistantModel" as never)}
          />
          {model.stored ? (
            <ListActionRow label={gt`Use project default`} onPress={() => model.update(null)} />
          ) : null}
          <AppText className="px-4 pb-3 text-xs text-foreground-secondary">{gt`Applies to new conversations. Live may use a separate voice model.`}</AppText>
        </>
      ) : null}
    </>
  );
}

function useAssistantModel() {
  const prefs = useAtomValue(mobilePreferencesAtom);
  const projects = useAtomValue(environmentProjects.projectsAtom);
  const save = useAtomCommand(saveMobilePreferences);
  const settings = prefs._tag === "Success" ? prefs.value : null;
  const ref = settings?.assistantProject;
  const project = projects.find(
    (p) => p.environmentId === ref?.environmentId && p.id === ref.projectId,
  );
  const serverConfig = useEnvironmentServerConfig(project?.environmentId ?? null);
  const config = project ? serverConfigForCwd(serverConfig, project.workspaceRoot) : null;
  const key = ref ? assistantModelKey(ref) : "";
  const stored = settings?.assistantModels?.[key] ?? null;
  const selected = project ? availableAssistantModel(config, stored, project.id) : null;
  function update(selection: ModelSelection | null) {
    if (!key) return;
    void save({
      transform: (current) => {
        const assistantModels = { ...current.assistantModels };
        if (selection) assistantModels[key] = selection;
        else delete assistantModels[key];
        return { assistantModels };
      },
    });
  }
  return { project, config, stored, selected, update, settings };
}

export function AssistantModelScreen() {
  const navigation = useNavigation();
  const { project, config, selected, update } = useAssistantModel();
  const [prompt, setPrompt] = useState("");
  const models = buildModelOptions(config, selected, undefined, project?.id ?? null);
  return (
    <ThreadSettingsPickerScreen
      environmentId={project?.environmentId ?? null}
      projectId={project?.id ?? null}
      cwd={project?.workspaceRoot ?? null}
      providerGroups={groupByProvider(models)}
      selectedModel={selected}
      prompt={prompt}
      onPromptChange={setPrompt}
      onSelectModel={(option) => update(option.selection)}
      onUpdateOptionSelections={(options) => {
        if (selected) update({ ...selected, options });
      }}
      runtimeMode={DEFAULT_RUNTIME_MODE}
      onUpdateRuntimeMode={() => {}}
      modelOnly
      onClose={() => navigation.goBack()}
    />
  );
}
