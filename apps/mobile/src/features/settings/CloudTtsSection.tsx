import { useAtom, useAtomRefresh, useAtomValue } from "@effect/atom-react";
import { useIsFocused } from "@react-navigation/native";
import {
  getCloudTtsConfiguration,
  updateCloudTtsConfiguration,
} from "@t3tools/client-runtime/voice-input";
import {
  AuthOrchestrationOperateScope,
  AuthSettingsWriteScope,
  CloudSpeechApiKey,
  CloudTtsVoiceId,
  type EnvironmentId,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { AsyncResult, Atom } from "effect/reactivity";
import { useGT } from "gt-react-native";
import { useState } from "react";
import { TextInput, View } from "react-native";
import { AppText as Text } from "../../components/ui/AppText";
import { ListActionRow } from "../../components/ui/ListActionRow";
import { ListChoiceRow } from "../../components/ui/ListChoiceRow";
import type { EnvironmentPresentation } from "../../state/environments";
import {
  environmentSession,
  useEnvironmentScope,
  useEnvironmentScopeDenied,
} from "../../state/session";
import { runSpeech } from "../voice-input/voiceDestination";
import { SettingsSection } from "./components/SettingsSection";

const selectedEnvironment = Atom.make<EnvironmentId | null>(null).pipe(Atom.keepAlive);
const isVoiceId = Schema.is(CloudTtsVoiceId);
const isApiKey = Schema.is(CloudSpeechApiKey);

const configurationAtom = Atom.family((id: EnvironmentId) =>
  Atom.make((get) =>
    Option.match(get(environmentSession.preparedConnectionValueAtom(id)), {
      onNone: () => Effect.succeed(null),
      onSome: (prepared) =>
        Effect.tryPromise({
          try: (signal) => runSpeech(getCloudTtsConfiguration(prepared), signal),
          catch: () => "configuration-unavailable" as const,
        }),
    }),
  ),
);

export function CloudTtsSection({
  environments,
  isReady,
}: {
  readonly environments: ReadonlyArray<EnvironmentPresentation>;
  readonly isReady: boolean;
}) {
  const gt = useGT();
  const focused = useIsFocused();
  const [selectedId, select] = useAtom(selectedEnvironment);
  const selected = environments.find((environment) => environment.environmentId === selectedId);
  return (
    <SettingsSection
      title={gt`Read aloud`}
      footer={gt`Text selected for read aloud is sent to ElevenLabs using this environment’s API key.`}
    >
      <View className="gap-1 px-4 py-3">
        <Text>ElevenLabs</Text>
        <Text className="text-sm text-foreground-muted">
          {!isReady
            ? gt`Loading environments…`
            : environments.length === 0
              ? gt`Pair an environment to configure read aloud.`
              : gt`Choose an environment to configure read aloud.`}
        </Text>
      </View>
      {environments.map((environment) => (
        <ListChoiceRow
          key={environment.environmentId}
          label={environment.label}
          description={environment.displayUrl ?? undefined}
          selected={environment.environmentId === selectedId}
          separated
          onPress={() => select(environment.environmentId)}
        />
      ))}
      {focused && selected ? (
        <EnvironmentTtsSettings key={selected.environmentId} environment={selected} />
      ) : null}
    </SettingsSection>
  );
}

function EnvironmentTtsSettings({ environment }: { environment: EnvironmentPresentation }) {
  const gt = useGT();
  const id = environment.environmentId;
  const prepared = useAtomValue(environmentSession.preparedConnectionValueAtom(id));
  const canRead = useEnvironmentScope(id, AuthOrchestrationOperateScope);
  const readDenied = useEnvironmentScopeDenied(id, AuthOrchestrationOperateScope);
  const canWrite = useEnvironmentScope(id, AuthSettingsWriteScope);
  const status =
    environment.connection.phase !== "connected"
      ? gt`Environment not connected`
      : !environment.serverConfig
        ? gt`Checking environment capabilities…`
        : !environment.serverConfig.environment.capabilities.cloudVoiceSynthesis
          ? gt`Update the environment to use read aloud.`
          : readDenied
            ? gt`This connection cannot view read-aloud settings.`
            : !canRead || Option.isNone(prepared)
              ? gt`Checking environment permissions…`
              : null;
  if (status !== null) {
    return (
      <Text className="border-t border-border-subtle px-4 py-3 text-sm text-foreground-muted">
        {status}
      </Text>
    );
  }
  return <CloudTtsEditor id={id} canWrite={canWrite} />;
}

function CloudTtsEditor({ id, canWrite }: { id: EnvironmentId; canWrite: boolean }) {
  const gt = useGT();
  const prepared = useAtomValue(environmentSession.preparedConnectionValueAtom(id));
  const configuration = useAtomValue(configurationAtom(id));
  const reload = useAtomRefresh(configurationAtom(id));
  const [voiceDraft, setVoiceDraft] = useState<string | null>(null);
  const [keyDraft, setKeyDraft] = useState("");
  const [saving, setSaving] = useState(false);
  const [saveFailed, setSaveFailed] = useState(false);

  if (!AsyncResult.isSuccess(configuration) || configuration.value === null) {
    return (
      <ListActionRow
        separated
        label={
          configuration._tag === "Failure"
            ? gt`Could not load read-aloud settings · Retry`
            : gt`Loading read-aloud settings…`
        }
        disabled={configuration._tag !== "Failure"}
        onPress={reload}
      />
    );
  }
  const saved = configuration.value;
  const voiceId = (voiceDraft ?? saved.voiceId ?? "").trim();
  const apiKey = keyDraft.trim();
  const editable = canWrite && !saving;
  const save = async (update: { readonly voiceId?: string; readonly key?: string | null }) => {
    if (!editable || Option.isNone(prepared)) return;
    setSaving(true);
    setSaveFailed(false);
    if (update.key !== undefined) setKeyDraft("");
    try {
      await runSpeech(updateCloudTtsConfiguration(prepared.value, update));
      if (update.voiceId !== undefined) setVoiceDraft(null);
      reload();
    } catch {
      setSaveFailed(true);
    } finally {
      setSaving(false);
    }
  };
  const voiceLabel = gt`ElevenLabs voice ID`;
  const keyLabel = gt`ElevenLabs API key`;
  return (
    <>
      <View className="gap-2 border-t border-border-subtle px-4 py-3">
        <Text className="text-sm text-foreground-muted">
          {saved.configured
            ? gt`Read aloud is configured.`
            : gt`Set a voice ID and an API key to configure read aloud.`}
        </Text>
        {!canWrite ? (
          <Text className="text-sm text-foreground-muted">{gt`This connection cannot edit read-aloud settings.`}</Text>
        ) : null}
        <Text>{voiceLabel}</Text>
        <TextInput
          accessibilityLabel={voiceLabel}
          autoCapitalize="none"
          autoCorrect={false}
          editable={editable}
          onChangeText={setVoiceDraft}
          value={voiceDraft ?? saved.voiceId ?? ""}
          className="rounded-lg bg-background px-3 py-2 text-foreground"
        />
      </View>
      {canWrite ? (
        <>
          <ListActionRow
            separated
            label={gt`Save voice ID`}
            disabled={!editable || !isVoiceId(voiceId) || voiceId === saved.voiceId}
            onPress={() => void save({ voiceId })}
          />
          <View className="gap-2 border-t border-border-subtle px-4 py-3">
            <Text>{keyLabel}</Text>
            <TextInput
              accessibilityLabel={keyLabel}
              autoCapitalize="none"
              autoComplete="off"
              autoCorrect={false}
              editable={editable}
              importantForAutofill="no"
              onChangeText={setKeyDraft}
              secureTextEntry
              value={keyDraft}
              className="rounded-lg bg-background px-3 py-2 text-foreground"
            />
          </View>
          <ListActionRow
            separated
            label={gt`Save API key`}
            disabled={!editable || !isApiKey(apiKey)}
            onPress={() => void save({ key: apiKey })}
          />
          <ListActionRow
            separated
            label={gt`Clear API key`}
            disabled={!editable}
            onPress={() => void save({ key: null })}
          />
        </>
      ) : null}
      {saving || saveFailed ? (
        <Text accessibilityLiveRegion="polite" className="px-4 py-3 text-sm text-foreground-muted">
          {saving
            ? gt`Saving read-aloud settings…`
            : gt`Could not save read-aloud settings. Check the connection and try again.`}
        </Text>
      ) : null}
    </>
  );
}
