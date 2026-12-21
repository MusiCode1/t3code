import { useIsFocused } from "@react-navigation/native";
import type { PreparedConnection } from "@t3tools/client-runtime/connection";
import { getCloudTtsConfiguration } from "@t3tools/client-runtime/voice-input";
import {
  AuthOrchestrationOperateScope,
  AuthSettingsWriteScope,
  READ_ALOUD_LABELS,
  type EnvironmentId,
} from "@t3tools/contracts";
import * as Option from "effect/Option";
import { useGT } from "gt-react-native";
import { useEffect, useRef, useState } from "react";
import { AppText as Text } from "../../components/ui/AppText";
import { ListActionRow } from "../../components/ui/ListActionRow";
import { ListChoiceRow } from "../../components/ui/ListChoiceRow";
import { ListSection } from "../../components/ui/ListSection";
import * as Dialog from "../../components/ui/Dialog";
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
import { runSpeech } from "../voice-input/voiceDestination";
import { ReadAloudSection } from "./ReadAloudSection";
import { VoiceCatalogEditor, isCatalogSource } from "./VoiceCatalogEditor";

export function AndroidReadAloudSection() {
  const gt = useGT();
  const focused = useIsFocused();
  const legacy = useReadAloudSettings();
  const { environments, isReady } = useEnvironments();
  const [chosenId, setChosenId] = useState<EnvironmentId | null>(null);
  const selected =
    environments.find((entry) => entry.environmentId === (chosenId ?? legacy.environmentId)) ??
    environments[0];
  return (
    <>
      <ListSection title={gt`Read-aloud environment`}>
        {environments.map((entry) => (
          <ListChoiceRow
            key={entry.environmentId}
            label={entry.label}
            selected={entry.environmentId === selected?.environmentId}
            onPress={() => setChosenId(entry.environmentId)}
          />
        ))}
        {(!isReady || environments.length === 0) && (
          <Text className="px-4 py-3 text-sm text-foreground-muted">
            {isReady ? gt`Pair an environment to configure read aloud.` : gt`Loading environments…`}
          </Text>
        )}
      </ListSection>
      {focused &&
        isReady &&
        (selected ? (
          <EnvironmentReadAloud key={selected.environmentId} environment={selected} />
        ) : (
          <ReadAloudSection />
        ))}
    </>
  );
}

function EnvironmentReadAloud({ environment }: { environment: EnvironmentPresentation }) {
  const gt = useGT();
  const id = environment.environmentId;
  const legacy = useReadAloudSettings();
  const { selection, saveSelection } = useVoiceCatalogSettings(id);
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

  const active = draft ?? selection;
  const save = async (value: VoiceCatalogSelection) => {
    if (!mounted.current || savingRef.current) return;
    savingRef.current = true;
    setSaving(true);
    setSaveError(false);
    readAloudController.stop();
    try {
      await saveSelection(value);
      setDraft(undefined);
    } catch {
      setSaveError(true);
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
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
    if (draft && sameSource(value, selection)) {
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
    { provider: "local", model: "", voice: "" },
    { provider: "xai", model: "", voice: "" },
    { provider: "openrouter", model: "", voice: "" },
    { provider: "elevenlabs", credential: "tts", model: "", voice: "" },
  ];
  if (showSharedAccount) {
    sources.push({ provider: "elevenlabs", credential: "legacy-speech", model: "", voice: "" });
  }
  sources.push({ provider: "gemini", credential: "tts", model: "", voice: "" });

  const previous = { voice: legacy.voice, model: legacy.model };
  const legacyManual: VoiceCatalogSelection | undefined =
    legacy.environmentId === id || legacy.environmentId === null
      ? legacy.provider === "elevenlabs"
        ? { ...previous, provider: "elevenlabs", credential: "legacy-speech" }
        : { ...previous, provider: legacy.provider }
      : undefined;
  const catalogSource = isCatalogSource(active) ? active : undefined;
  return (
    <>
      {!selection && (
        <PreviousReadAloudChoices
          legacyManual={legacyManual}
          prepared={canOperate && environment.connection.phase === "connected" ? prepared : null}
          saving={saving}
          named={named}
          onChoose={(value) => {
            if (
              value.provider === "system" ||
              value.provider === "off" ||
              value.provider === "local"
            ) {
              void save(value);
              return;
            }
            if (isCatalogSource(value)) {
              readAloudController.stop();
              setDraft(value);
            } else {
              confirmCloud(value, () => void save(value));
            }
          }}
        />
      )}
      <ReadAloudSection
        environmentSource={{
          environmentId: id,
          selection: catalogSource || active?.provider === "gemini" ? undefined : active,
          saveSelection: (value) =>
            void save(
              value.provider === "elevenlabs"
                ? { ...value, provider: "elevenlabs" }
                : {
                    ...value,
                    provider: value.provider,
                  },
            ),
          providerLabel: selection ? named(selection) : gt`Choose a speech provider`,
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
      {saveError && (
        <Text accessibilityRole="alert" className="px-2 text-sm text-danger">
          {gt`Could not save read-aloud settings. Check the connection and try again.`}
        </Text>
      )}
    </>
  );
}

function PreviousReadAloudChoices({
  legacyManual,
  prepared,
  saving,
  named,
  onChoose,
}: {
  legacyManual: VoiceCatalogSelection | undefined;
  prepared: PreparedConnection | null;
  saving: boolean;
  named: (value: VoiceCatalogSelection) => string;
  onChoose: (value: VoiceCatalogSelection) => void;
}) {
  const gt = useGT();
  const [automatic, setAutomatic] = useState<{
    prepared: NonNullable<typeof prepared>;
    voice: string;
  }>();
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Read the existing automatic selection for this connection.
  useEffect(() => {
    if (!prepared) return;
    const abort = new AbortController();
    void runSpeech(getCloudTtsConfiguration(prepared), abort.signal).then(
      (result) => {
        if (!abort.signal.aborted && result.voiceId)
          setAutomatic({ prepared, voice: result.voiceId });
      },
      () => {},
    );
    return () => abort.abort();
  }, [prepared]);
  const voice = prepared && automatic?.prepared === prepared ? automatic.voice : undefined;
  const legacyAutomatic: VoiceCatalogSelection | undefined = voice
    ? { provider: "elevenlabs", credential: "tts", voice, model: "" }
    : undefined;
  if (!legacyAutomatic && !legacyManual) return null;
  return (
    <ListSection
      title={gt`Previous read-aloud choices`}
      footer={gt`Choose a setting to use for both automatic and manual read aloud.`}
    >
      {legacyAutomatic && (
        <ListActionRow
          label={gt`Previously used for automatic read aloud`}
          detail={`${named(legacyAutomatic)} · ${legacyAutomatic.voice}`}
          disabled={saving}
          onPress={() => onChoose(legacyAutomatic)}
        />
      )}
      {legacyManual && (
        <ListActionRow
          label={gt`Previously used for manual read aloud`}
          detail={
            legacyManual.voice
              ? `${named(legacyManual)} · ${legacyManual.voice}`
              : named(legacyManual)
          }
          disabled={saving}
          onPress={() => onChoose(legacyManual)}
        />
      )}
    </ListSection>
  );
}
