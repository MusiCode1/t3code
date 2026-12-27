import { AssistantLaunchSettings } from "./AssistantLaunchSettings";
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
        <AssistantLaunchSettings hasProject={Boolean(selectedProject)} />
      </View>
      <AppText className="mt-1.5 px-2 text-xs text-foreground-secondary">
        {assistantProject
          ? preferencesResult._tag === "Success" && preferencesResult.value.assistantExternal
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
