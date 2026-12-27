import { useEnvironmentServerConfig } from "../../../state/entities";
import { useNavigation } from "@react-navigation/native";
import { DEFAULT_RUNTIME_MODE, type ModelSelection } from "@t3tools/contracts";
import { ThemedSwitch } from "../../../components/ui/ThemedSwitch";
import { ListRowLayout } from "../../../components/ui/ListRowLayout";
import { buildModelOptions, groupByProvider, serverConfigForCwd } from "../../../lib/modelOptions";
import { ThreadSettingsPickerScreen } from "../../threads/ThreadSettingsSheet";
import { assistantModelKey, availableAssistantModel } from "./createAssistantThread";
import { useAtomValue } from "@effect/atom-react";
import IconCheck from "@tabler/icons-react-native/IconCheck";
import { useGT } from "gt-react-native";
import { useState } from "react";
import { Modal, Pressable, ScrollView, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppText } from "../../../components/ui/AppText";
import { ListActionRow } from "../../../components/ui/ListActionRow";
import { useControlTheme } from "../../../components/ui/useControlTheme";
import { useUiLanguage } from "../../../i18n";
import { makePermissionStatusAtom } from "../../../lib/permissionStatusAtom";
import { environmentPresentations } from "../../../state/presentation";
import { mobilePreferencesAtom, saveMobilePreferences } from "../../../state/preferences";
import { environmentProjects } from "../../../state/projects";
import { useAtomCommand } from "../../../state/use-atom-command";
import { PhoneAccessSettings } from "./PhoneAccessSettings";
import { androidVoiceOverlay } from "../io/androidVoiceOverlay";

const roleAtom = makePermissionStatusAtom<"active" | "inactive" | "unavailable">({
  label: "mobile:android-assistant-role",
  initial: "unavailable",
  read: () =>
    androidVoiceOverlay?.assistantRole?.().catch(() => "unavailable") ??
    Promise.resolve("unavailable"),
});

function projectInitials(name: string): string {
  const trimmed = name.trim();
  if (!trimmed) return "?";
  const parts = trimmed.split(/[\s\-_/]+/).filter(Boolean);
  if (parts.length >= 2) {
    return `${parts[0]![0] ?? ""}${parts[1]![0] ?? ""}`.toUpperCase();
  }
  return trimmed.slice(0, 2).toUpperCase();
}

export function AndroidAssistantSettings() {
  const gt = useGT();
  const insets = useSafeAreaInsets();
  const { direction } = useUiLanguage();
  const { colors } = useControlTheme();
  const model = useAssistantModel();
  const navigation = useNavigation();
  const role = useAtomValue(roleAtom);
  const preferencesResult = useAtomValue(mobilePreferencesAtom);
  const projects = useAtomValue(environmentProjects.projectsAtom);
  const presentations = useAtomValue(environmentPresentations.presentationsAtom);
  const savePreferences = useAtomCommand(saveMobilePreferences);
  const [failed, setFailed] = useState(false);
  const [pickerOpen, setPickerOpen] = useState(false);

  if (!androidVoiceOverlay?.chooseAssistant) return null;

  const assistantProject =
    preferencesResult._tag === "Success"
      ? (preferencesResult.value.assistantProject ?? null)
      : null;
  const activeProjects = projects.filter((project) => {
    const env = presentations.get(project.environmentId);
    return env !== undefined && env.entry.enabled !== false;
  });
  const environmentCount = new Set(activeProjects.map((project) => project.environmentId)).size;
  const selectedProject = assistantProject
    ? activeProjects.find(
        (project) =>
          project.environmentId === assistantProject.environmentId &&
          project.id === assistantProject.projectId,
      )
    : undefined;

  const selectProject = (
    next: { readonly environmentId: string; readonly projectId: string } | null,
  ) => {
    setPickerOpen(false);
    void savePreferences({ assistantProject: next });
  };

  return (
    <View className="px-5 pt-3">
      <AppText className="mb-1.5 px-2 text-xs font-semibold text-foreground-secondary">
        {gt`Assistant`}
      </AppText>
      <View className="overflow-hidden rounded-2xl bg-secondary">
        <ListActionRow
          label={gt`Default assistant`}
          description={
            failed || role === "unavailable"
              ? gt`Not available on this device`
              : role === "active"
                ? gt`T3 Code`
                : gt`Choose in Android settings`
          }
          disabled={role === "unavailable"}
          onPress={() => {
            void androidVoiceOverlay
              ?.chooseAssistant?.()
              .then((opened) => setFailed(!opened))
              .catch(() => setFailed(true));
          }}
        />
        <View className="h-px bg-separator" />
        <ListActionRow
          label={gt`Assistant project`}
          description={
            selectedProject
              ? selectedProject.title
              : assistantProject
                ? gt`Project unavailable`
                : gt`Choose each time`
          }
          onPress={() => setPickerOpen(true)}
        />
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
        {selectedProject ? (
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
      </View>
      <AppText className="mt-1.5 px-2 text-xs text-foreground-secondary">
        {assistantProject
          ? model.settings?.assistantExternal
            ? gt`Apps can start the microphone in this project.`
            : gt`Opening the assistant shows the floating window in this project. The microphone stays off until you tap.`
          : gt`Opening the assistant shows the conversation list.`}
      </AppText>

      <PhoneAccessSettings />
      <Modal
        visible={pickerOpen}
        transparent
        animationType="fade"
        onRequestClose={() => setPickerOpen(false)}
      >
        <View className="flex-1 justify-end bg-black/50" style={{ direction }}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={gt`Close`}
            className="flex-1"
            onPress={() => setPickerOpen(false)}
          />
          <View
            className="max-h-[75%] rounded-t-3xl bg-card px-4 pt-4"
            style={{ paddingBottom: Math.max(insets.bottom, 16) + 8 }}
          >
            <AppText accessibilityRole="header" className="mb-3 px-2 text-lg font-semibold">
              {gt`Assistant project`}
            </AppText>
            <ScrollView
              bounces={false}
              contentContainerClassName="overflow-hidden rounded-2xl bg-secondary"
            >
              {activeProjects.map((project, index) => {
                const isSelected =
                  assistantProject !== null &&
                  assistantProject.environmentId === project.environmentId &&
                  assistantProject.projectId === project.id;
                const envLabel = presentations.get(project.environmentId)?.entry.target.label;
                return (
                  <View key={`${project.environmentId}:${project.id}`}>
                    {index > 0 ? <View className="h-px bg-separator" /> : null}
                    <Pressable
                      accessibilityRole="radio"
                      accessibilityState={{ checked: isSelected }}
                      onPress={() =>
                        selectProject({
                          environmentId: project.environmentId,
                          projectId: project.id,
                        })
                      }
                      className="min-h-14 flex-row items-center gap-3 px-4 py-2.5 active:opacity-70"
                    >
                      <View className="h-6 w-6 items-center justify-center rounded-md bg-primary/15">
                        <AppText className="text-[11px] font-bold text-primary">
                          {projectInitials(project.title)}
                        </AppText>
                      </View>
                      <View className="flex-1">
                        <AppText className="text-base font-medium" numberOfLines={1}>
                          {project.title}
                        </AppText>
                        {environmentCount > 1 && envLabel ? (
                          <AppText className="text-xs text-foreground-secondary" numberOfLines={1}>
                            {envLabel}
                          </AppText>
                        ) : null}
                      </View>
                      {isSelected ? (
                        <IconCheck
                          size={20}
                          color={colors["--color-foreground"]}
                          strokeWidth={2.2}
                        />
                      ) : null}
                    </Pressable>
                  </View>
                );
              })}
              {activeProjects.length > 0 ? <View className="h-px bg-separator" /> : null}
              <Pressable
                accessibilityRole="radio"
                accessibilityState={{ checked: assistantProject === null }}
                onPress={() => selectProject(null)}
                className="min-h-14 flex-row items-center gap-3 px-4 py-2.5 active:opacity-70"
              >
                <AppText className="flex-1 text-base font-medium">{gt`Choose each time`}</AppText>
                {assistantProject === null ? (
                  <IconCheck size={20} color={colors["--color-foreground"]} strokeWidth={2.2} />
                ) : null}
              </Pressable>
            </ScrollView>
          </View>
        </View>
      </Modal>
    </View>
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
