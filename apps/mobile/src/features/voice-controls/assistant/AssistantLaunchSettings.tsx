import { useEnvironmentServerConfig } from "../../../state/entities";
import { useNavigation } from "@react-navigation/native";
import { DEFAULT_RUNTIME_MODE } from "@t3tools/contracts/providerPolicy";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import { SettingsSwitchRow } from "../../settings/components/SettingsSwitchRow";
import { ListRow } from "../../../components/ui/ListRow";
import { buildModelOptions, groupByProvider, serverConfigForCwd } from "../../../lib/modelOptions";
import { ThreadSettingsPickerScreen } from "../../threads/ThreadSettingsSheet";
import { assistantModelKey, availableAssistantModel } from "./createAssistantThread";
import { useAtomValue } from "@effect/atom-react";
import { useGT } from "gt-react-native";
import { useState } from "react";
import { SettingsSection } from "../../settings/components/SettingsSection";
import { ListActionRow } from "../../../components/ui/ListActionRow";
import { mobilePreferencesAtom, saveMobilePreferences } from "../../../state/preferences";
import { environmentProjects } from "../../../state/projects";
import { useAtomCommand } from "../../../state/use-atom-command";

export function AssistantLaunchSettings({ hasProject }: { readonly hasProject: boolean }) {
  const gt = useGT();
  const model = useAssistantModel();
  const navigation = useNavigation();
  const savePreferences = useAtomCommand(saveMobilePreferences);
  const quiet = model.settings?.assistantQuiet ?? 2000;
  const repeat = model.settings?.assistantRepeat ?? "recent";
  return (
    <SettingsSection
      separated
      footer={
        hasProject
          ? gt`Applies to new conversations. Live may use a separate voice model.`
          : undefined
      }
    >
      <SettingsSwitchRow
        label={gt`Allow external microphone activation`}
        subtitle={gt`Any app on this phone can start recording or Live through T3 when enabled.`}
        value={model.settings?.assistantExternal === true}
        onValueChange={(assistantExternal) => void savePreferences({ assistantExternal })}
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
      <ListActionRow
        label={gt`Repeat activation`}
        description={
          repeat === "new"
            ? gt`Always start a new conversation`
            : repeat === "caller"
              ? gt`Follow the calling app`
              : gt`Continue the last conversation`
        }
        onPress={() =>
          void savePreferences({
            assistantRepeat: repeat === "recent" ? "new" : repeat === "new" ? "caller" : "recent",
          })
        }
      />
      <ListActionRow
        label={gt`Finish after silence`}
        description={
          quiet === 0
            ? gt`Off`
            : quiet === 1500
              ? gt`1.5 seconds`
              : quiet === 2000
                ? gt`2 seconds`
                : gt`3 seconds`
        }
        onPress={() =>
          void savePreferences({
            assistantQuiet: quiet === 0 ? 1500 : quiet === 1500 ? 2000 : quiet === 2000 ? 3000 : 0,
          })
        }
      />
      <SettingsSwitchRow
        label={gt`Also finish button recordings after silence`}
        value={model.settings?.assistantButtonSilence === true}
        onValueChange={(assistantButtonSilence) => void savePreferences({ assistantButtonSilence })}
      />
      <SettingsSwitchRow
        label={gt`Automatic app access`}
        subtitle={gt`The agent can see your screen and use apps each time the assistant starts, even when another app starts it.`}
        value={model.settings?.assistantAppAccess === true}
        onValueChange={(assistantAppAccess) => void savePreferences({ assistantAppAccess })}
      />
      <SettingsSwitchRow
        label={gt`Allow the assistant while locked`}
        subtitle={gt`Anyone nearby can give the agent instructions and hear its replies.`}
        value={model.settings?.assistantLocked === true}
        onValueChange={(assistantLocked) => void savePreferences({ assistantLocked })}
      />
      {hasProject ? (
        <ListRow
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
      ) : null}
      {hasProject && model.stored ? (
        <ListActionRow label={gt`Use project default`} onPress={() => model.update(null)} />
      ) : null}
    </SettingsSection>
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
