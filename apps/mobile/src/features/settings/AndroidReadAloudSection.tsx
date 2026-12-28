import { useAtomValue } from "@effect/atom-react";
import { useIsFocused } from "@react-navigation/native";
import { AuthOrchestrationOperateScope, AuthSettingsWriteScope } from "@t3tools/contracts/auth";
import { READ_ALOUD_LABELS } from "@t3tools/contracts/readAloud";
import * as Option from "effect/Option";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { useGT } from "gt-react-native";
import { useEffect, useRef, useState } from "react";
import { AppText as Text } from "../../components/ui/AppText";
import { ListActionRow } from "../../components/ui/ListActionRow";
import { ListChoiceRow } from "../../components/ui/ListChoiceRow";
import { ListToggleRow } from "../../components/ui/ListToggleRow";
import { ListSection } from "../../components/ui/ListSection";
import * as Dialog from "../../components/ui/Dialog";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import { mobilePreferencesAtom, saveMobilePreferences } from "../../state/preferences";
import { useAtomCommand } from "../../state/use-atom-command";
import { useProjects } from "../../state/entities";
import { type EnvironmentPresentation, useEnvironments } from "../../state/environments";
import {
  useEnvironmentScope,
  useEnvironmentScopeDenied,
  usePreparedConnection,
} from "../../state/session";
import { readAloudController } from "../read-aloud/playback";
import { useReadAloudSettings } from "../read-aloud/useReadAloudSettings";
import {
  useVoiceCatalogSettings,
  type VoiceCatalogSelection,
} from "../read-aloud/voiceCatalogSettings";
import {
  inheritedSelection,
  playbackOptions,
  serverSelection,
} from "../read-aloud/voiceCatalogSelection";
import { rememberReadingEnvironment, useReadingScope } from "../read-aloud/readingEnvironment";
import { ReadAloudSection } from "./ReadAloudSection";
import { VoiceCatalogEditor, isCatalogSource } from "./VoiceCatalogEditor";

export function AndroidReadAloudSection() {
  const gt = useGT();
  const focused = useIsFocused();
  const legacy = useReadAloudSettings();
  const { environments, isReady } = useEnvironments();
  const scope = useReadingScope();
  const [expanded, setExpanded] = useState<"environment" | "scope">();
  const selected =
    environments.find(
      (entry) => entry.environmentId === (scope?.environmentId ?? legacy.environmentId),
    ) ??
    environments.find((entry) => entry.connection.phase === "connected") ??
    environments[0];
  const projects = useProjects()
    .filter((project) => project.environmentId === selected?.environmentId)
    .sort((left, right) => left.title.localeCompare(right.title));
  const project = projects.find((entry) => entry.id === scope?.projectId);
  return (
    <>
      <MusicSection />
      <ListSection separated>
        {selected && (
          <ListActionRow
            label={gt`Read-aloud environment`}
            detail={selected.label}
            description={selected.displayUrl ?? undefined}
            disabled={environments.length < 2}
            onPress={() => setExpanded(expanded === "environment" ? undefined : "environment")}
          />
        )}
        {expanded === "environment" &&
          environments.map((entry) => (
            <ListChoiceRow
              key={entry.environmentId}
              label={entry.label}
              description={entry.displayUrl ?? undefined}
              selected={entry.environmentId === selected?.environmentId}
              onPress={() => {
                rememberReadingEnvironment(entry.environmentId);
                setExpanded(undefined);
              }}
            />
          ))}
        {selected && projects.length > 0 && (
          <ListActionRow
            label={gt`Voice applies to`}
            detail={project?.title ?? gt`Whole environment`}
            onPress={() => setExpanded(expanded === "scope" ? undefined : "scope")}
          />
        )}
        {expanded === "scope" && selected && (
          <>
            <ListChoiceRow
              label={gt`Whole environment`}
              selected={!project}
              onPress={() => {
                rememberReadingEnvironment(selected.environmentId);
                setExpanded(undefined);
              }}
            />
            {projects.map((entry) => (
              <ListChoiceRow
                key={entry.id}
                label={entry.title}
                description={entry.workspaceRoot}
                selected={entry.id === project?.id}
                onPress={() => {
                  rememberReadingEnvironment(entry.environmentId, entry.id);
                  setExpanded(undefined);
                }}
              />
            ))}
          </>
        )}
        {(!isReady || environments.length === 0) && (
          <Text className="px-4 py-3 text-sm text-foreground-muted">
            {isReady ? gt`Pair an environment to configure read aloud.` : gt`Loading environments…`}
          </Text>
        )}
      </ListSection>
      {focused &&
        isReady &&
        (selected ? (
          <EnvironmentReadAloud
            key={`${selected.environmentId}:${project?.id ?? ""}`}
            environment={selected}
            project={project}
            projects={projects}
          />
        ) : (
          <ReadAloudSection />
        ))}
    </>
  );
}

function MusicSection() {
  const gt = useGT();
  const preferences = useAtomValue(mobilePreferencesAtom);
  const save = useAtomCommand(saveMobilePreferences);
  const pause =
    AsyncResult.isSuccess(preferences) && preferences.value.readAloudMusicMode === "pause";
  return (
    <ListSection
      separated
      title={gt`Music during read aloud`}
      footer={gt`Ask the music player to lower the volume or pause during speech. Resuming depends on the player.`}
    >
      <ListChoiceRow
        label={gt`Lower volume`}
        selected={!pause}
        onPress={() => void save({ readAloudMusicMode: "duck" })}
      />
      <ListChoiceRow
        label={gt`Pause music`}
        selected={pause}
        onPress={() => void save({ readAloudMusicMode: "pause" })}
      />
    </ListSection>
  );
}

function ToolDescriptionsSection() {
  const gt = useGT();
  const preferences = useAtomValue(mobilePreferencesAtom);
  const savePreferences = useAtomCommand(saveMobilePreferences);
  return (
    <ListSection
      footer={gt`While the agent works in read aloud, hear its short description of what it is doing. Some are skipped so speech keeps up.`}
    >
      <ListToggleRow
        label={gt`Read tool descriptions`}
        value={
          AsyncResult.isSuccess(preferences) && preferences.value.readToolDescriptions === true
        }
        onValueChange={(readToolDescriptions) => void savePreferences({ readToolDescriptions })}
      />
    </ListSection>
  );
}

function EnvironmentReadAloud({
  environment,
  project,
  projects,
}: {
  readonly environment: EnvironmentPresentation;
  readonly project: EnvironmentProject | undefined;
  readonly projects: ReadonlyArray<EnvironmentProject>;
}) {
  const gt = useGT();
  const id = environment.environmentId;
  const legacy = useReadAloudSettings();
  const savePreferences = useAtomCommand(saveMobilePreferences);
  const {
    selection: environmentSelection,
    projectSelection,
    legacy: manual,
    saveSelection,
    saveProjectSelection,
  } = useVoiceCatalogSettings(id, project?.id);
  const selection = projectSelection ?? environmentSelection;
  const serverVoice = environment.serverConfig?.settings.cloudTts.voiceId;
  const inherited = inheritedSelection(id, manual, serverVoice);
  const server = serverSelection(serverVoice);
  const prepared = Option.getOrNull(usePreparedConnection(id));
  const canOperate = useEnvironmentScope(id, AuthOrchestrationOperateScope);
  const denied = useEnvironmentScopeDenied(id, AuthOrchestrationOperateScope);
  const canManage = useEnvironmentScope(id, AuthSettingsWriteScope);
  const [draft, setDraft] = useState<VoiceCatalogSelection>();
  const [saveError, setSaveError] = useState(false);
  const [saving, setSaving] = useState(false);
  const savingRef = useRef(false);
  const mounted = useRef(false);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Ignore confirmation callbacks from a screen that has left.
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const saved = selection ?? inherited;
  const active = draft ?? saved;
  const save = async (value: VoiceCatalogSelection | null) => {
    const existingProjects =
      environment.connection.phase === "connected"
        ? new Set(projects.map((entry) => entry.id))
        : undefined;
    if (!mounted.current || savingRef.current) return;
    savingRef.current = true;
    setSaving(true);
    setSaveError(false);
    readAloudController.stop();
    try {
      if (project) {
        await saveProjectSelection(value, existingProjects);
      } else if (value) {
        await saveSelection(value);
      }
      setDraft(undefined);
    } catch {
      setSaveError(true);
    }
    savingRef.current = false;
    setSaving(false);
  };

  const showSharedAccount =
    Boolean(environment.serverConfig?.settings.cloudSpeechCredentials?.elevenlabs) ||
    (selection?.provider === "elevenlabs" && selection.credential !== "tts") ||
    (draft?.provider === "elevenlabs" && draft.credential !== "tts") ||
    (!selection &&
      legacy.provider === "elevenlabs" &&
      (legacy.environmentId === id || legacy.environmentId === null));
  const named = (value: VoiceCatalogSelection) => {
    switch (value.provider) {
      case "off":
        return gt({ context: "read aloud disabled" })`Off`;
      case "system":
        return gt`System voices`;
      case "local":
        return gt`Local model`;
      case "gemini":
        return gt`Gemini`;
      case "elevenlabs":
        if (!showSharedAccount) return READ_ALOUD_LABELS.elevenlabs;
        return value.credential === "tts"
          ? gt`ElevenLabs (read-aloud key)`
          : gt`ElevenLabs (shared dictation key)`;
      default:
        return READ_ALOUD_LABELS[value.provider];
    }
  };

  const confirmCloud = (value: VoiceCatalogSelection, accept: () => void) => {
    const name = value.provider === "gemini" ? "Gemini" : READ_ALOUD_LABELS[value.provider];
    Dialog.confirm({
      title: gt`Read replies aloud with ${{ name }}?`,
      message: gt`Read-aloud text and samples are sent to ${{ name }} through ${{ environment: environment.label }} and may incur API charges.`,
      confirmText: gt`Use ${{ provider: name }}`,
      onConfirm: accept,
    });
  };

  const sameSource = (value: VoiceCatalogSelection, current: VoiceCatalogSelection | undefined) =>
    value.provider === current?.provider &&
    (!isCatalogSource(value) ||
      (isCatalogSource(current) && value.credential === current.credential));
  const choose = (value: VoiceCatalogSelection) => {
    if (sameSource(value, active)) return;
    if (draft && sameSource(value, saved)) {
      setDraft(undefined);
      return;
    }
    if (isCatalogSource(value)) {
      readAloudController.stop();
      setSaveError(false);
      setDraft(value);
    } else if (value.provider === "local") {
      void save(value);
    } else {
      confirmCloud(value, () => void save(value));
    }
  };
  const sources: VoiceCatalogSelection[] = [
    { provider: "elevenlabs", credential: "tts", model: "", voice: "" },
    { provider: "gemini", credential: "tts", model: "", voice: "" },
    { provider: "local", model: "", voice: "" },
    { provider: "xai", model: "", voice: "" },
    { provider: "openrouter", model: "", voice: "" },
  ];
  if (showSharedAccount) {
    sources.push({ provider: "elevenlabs", credential: "legacy-speech", model: "", voice: "" });
  }
  const catalogSource = isCatalogSource(active) ? active : undefined;
  return (
    <>
      {project && (
        <ListSection
          footer={
            projectSelection
              ? gt`Only conversations in this project use this voice.`
              : gt`Choose a voice below to use a different one only in this project.`
          }
        >
          <ListActionRow
            label={projectSelection ? gt`Return to the environment voice` : gt`Same as environment`}
            disabled={saving || !projectSelection}
            onPress={() => void save(null)}
          />
        </ListSection>
      )}
      {!project && !selection && !draft && manual && server && (
        <ListSection
          footer={gt`The server voice is used for automatic reading. Choose it to read messages with the same voice.`}
        >
          <ListActionRow
            label={gt`Use ElevenLabs for both`}
            detail={gt`Manual reading · ${{ provider: inherited ? named(inherited) : gt`Choose a speech provider` }}`}
            disabled={saving || !canOperate}
            onPress={() => confirmCloud(server, () => void save(server))}
          />
        </ListSection>
      )}
      <ReadAloudSection
        environmentSource={{
          environmentId: id,
          selection: catalogSource || active?.provider === "gemini" ? undefined : active,
          savePlayback: (patch) =>
            void savePreferences({
              transform: (current) => ({
                readAloudPlayback: playbackOptions({
                  ...legacy,
                  ...current.readAloudPlayback,
                  ...patch,
                }),
              }),
            }),
          saveSelection: (value) =>
            void save(
              value.provider === "elevenlabs"
                ? { ...value, provider: "elevenlabs" }
                : {
                    ...value,
                    provider: value.provider,
                  },
            ),
          providerLabel: active ? named(active) : gt`Choose a speech provider`,
          disabled: saving,
          cloudChoices: {
            title: environment.label,
            rows: sources.map((value) => ({
              key: `${value.provider}:${isCatalogSource(value) ? (value.credential ?? "") : ""}`,
              label: named(value),
              selected: sameSource(value, active),
              choose: () => choose(value),
            })),
          },
          cloudEditor: catalogSource ? (
            <VoiceCatalogEditor
              key={`${catalogSource.provider}:${catalogSource.credential}`}
              selection={catalogSource}
              providerLabel={named(catalogSource)}
              prepared={
                canOperate && environment.connection.phase === "connected" ? prepared : null
              }
              unavailable={
                environment.connection.phase !== "connected"
                  ? gt`Environment not connected`
                  : denied
                    ? gt`This connection cannot view read-aloud settings.`
                    : gt`Checking environment permissions…`
              }
              canManage={canManage}
              saving={saving}
              speed={legacy.speed}
              pending={draft !== undefined}
              onCancel={() => setDraft(undefined)}
              onSelect={(value) => {
                if (draft) confirmCloud(value, () => void save(value));
                else void save(value);
              }}
            />
          ) : null,
        }}
      />
      <ToolDescriptionsSection />
      {saveError && (
        <Text accessibilityRole="alert" className="px-2 text-sm text-danger">
          {gt`Could not save read-aloud settings. Check the connection and try again.`}
        </Text>
      )}
    </>
  );
}
