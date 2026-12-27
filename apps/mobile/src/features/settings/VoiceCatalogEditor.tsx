import type { PreparedConnection } from "@t3tools/client-runtime/connection";
import { CloudSpeechApiKey } from "@t3tools/contracts/speech";
import * as Schema from "effect/Schema";
import * as HttpClientError from "effect/http/HttpClientError";
import { getLocale, part, plural, useGT, useMessages } from "gt-react-native";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { TextInput, View } from "react-native";
import { AppText as Text } from "../../components/ui/AppText";
import { ListActionRow } from "../../components/ui/ListActionRow";
import * as Dialog from "../../components/ui/Dialog";
import { ListSection } from "../../components/ui/ListSection";
import { readAloudController } from "../read-aloud/playback";
import {
  loadVoiceCatalog,
  readVoiceCatalogSample,
  setVoiceCatalogKey,
} from "../read-aloud/voiceCatalogClient";
import type { VoiceCatalogSelection } from "../read-aloud/voiceCatalogSettings";
import { CatalogPicker } from "./CatalogPicker";
import { geminiVoiceDescriptions } from "./geminiVoiceDescriptions";

type CatalogSource = Extract<VoiceCatalogSelection, { provider: "elevenlabs" | "gemini" }>;
type CatalogResult = Awaited<ReturnType<typeof loadVoiceCatalog>>;

export function isCatalogSource(
  selection: VoiceCatalogSelection | undefined,
): selection is CatalogSource {
  return selection?.provider === "elevenlabs" || selection?.provider === "gemini";
}

const isApiKey = Schema.is(CloudSpeechApiKey);

function isMissingRoute(status: unknown) {
  return status === 404 || status === 405 || status === 501;
}

function catalogFailure(error: unknown) {
  const cause =
    !HttpClientError.isHttpClientError(error) &&
    typeof error === "object" &&
    error !== null &&
    "cause" in error
      ? error.cause
      : error;
  if (HttpClientError.isHttpClientError(cause) && isMissingRoute(cause.response?.status)) {
    return "old-server";
  }
  if (
    typeof cause === "object" &&
    cause !== null &&
    "status" in cause &&
    isMissingRoute(cause.status)
  )
    return "old-server";
  return "failed";
}

export function VoiceCatalogEditor({
  selection,
  providerLabel,
  prepared,
  unavailable,
  canManage,
  saving,
  speed,
  pending,
  onCancel,
  onSelect,
}: {
  selection: CatalogSource;
  providerLabel: string;
  prepared: PreparedConnection | null;
  unavailable: string;
  canManage: boolean;
  saving: boolean;
  speed: number;
  pending: boolean;
  onCancel: () => void;
  onSelect: (selection: VoiceCatalogSelection) => void;
}) {
  const gt = useGT();
  const messages = useMessages();
  const { provider } = selection;
  const credential = selection.credential ?? (provider === "elevenlabs" ? "legacy-speech" : "tts");
  const [browse, setBrowse] = useState(false);
  const [manage, setManage] = useState(false);
  const [revision, setRevision] = useState(0);
  const [result, setResult] = useState<{
    prepared: PreparedConnection;
    revision: number;
    value: CatalogResult | "failed" | "old-server";
  }>();
  const [keyInput, setKeyInput] = useState<{ prepared: PreparedConnection; text: string }>();
  const [keyWrite, setKeyWrite] = useState<{
    prepared: PreparedConnection;
    status: "saving" | "failed";
  }>();
  const keyDraft = keyInput?.prepared === prepared ? keyInput.text : "";
  const keyState = keyWrite?.prepared === prepared ? keyWrite.status : null;
  const writeRequest = useRef<AbortController>(null);
  const writeConnection = useRef<PreparedConnection | null>(null);
  const playback = useSyncExternalStore(
    readAloudController.subscribe,
    readAloudController.getSnapshot,
  );
  const preview = playback.id === "preview";
  const playing = preview && playback.status !== "error";
  const retry = () => setRevision((value) => value + 1);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Fetch the catalog only for the current connection and account.
  useEffect(() => {
    if (!prepared) return;
    const abort = new AbortController();
    const publish = (value: CatalogResult | "failed" | "old-server") => {
      if (!abort.signal.aborted) setResult({ prepared, revision, value });
    };
    void loadVoiceCatalog(prepared, provider, credential, abort.signal).then(publish, (error) =>
      publish(catalogFailure(error)),
    );
    return () => abort.abort();
  }, [prepared, provider, credential, revision]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Cancel work bound to this editor's connection when it leaves.
  useEffect(() => {
    writeConnection.current = canManage ? prepared : null;
    return () => {
      writeConnection.current = null;
      writeRequest.current?.abort();
      writeRequest.current = null;
      if (readAloudController.getSnapshot().id === "preview") readAloudController.stop();
    };
  }, [prepared, canManage]);

  const catalog =
    result?.prepared === prepared && result.revision === revision ? result.value : undefined;
  const ready = typeof catalog === "object" && catalog.configured;
  const selected = ready ? catalog.voices.find((voice) => voice.id === selection.voice) : undefined;
  const showPicker = browse || pending || !selection.voice;
  const voiceLabel = gt`Voice for ${{ provider: providerLabel }}`;
  const apiKeyLabel = gt`Read-aloud API key`;
  const writeKey = async (key: string | null) => {
    if (
      !prepared ||
      writeConnection.current !== prepared ||
      credential !== "tts" ||
      (key !== null && !isApiKey(key)) ||
      writeRequest.current
    )
      return;
    const request = new AbortController();
    writeRequest.current = request;
    setKeyWrite({ prepared, status: "saving" });
    setKeyInput(undefined);
    readAloudController.stop();
    try {
      await setVoiceCatalogKey(prepared, provider, key, request.signal);
      if (!request.signal.aborted) {
        setKeyWrite(undefined);
        retry();
      }
    } catch {
      if (!request.signal.aborted) setKeyWrite({ prepared, status: "failed" });
    }
    if (writeRequest.current === request) writeRequest.current = null;
  };

  return (
    <>
      <ListSection title={voiceLabel}>
        {ready && catalog.voices.length > 0 && (
          <ListActionRow
            label={selected?.name ?? (selection.voice || gt`Choose a voice`)}
            detail={showPicker ? undefined : gt`Change voice`}
            disabled={saving || pending || keyState === "saving"}
            onPress={() => setBrowse(!browse)}
          />
        )}
        {selection.voice && !selected && (!ready || !catalog.voices.length) && (
          <Text className="px-4 py-3" accessibilityLiveRegion="polite">
            {selection.voice}
          </Text>
        )}
        {!prepared ? (
          <Text className="px-4 py-3 text-sm text-foreground-muted">{unavailable}</Text>
        ) : !catalog ? (
          <Text
            className="px-4 py-3 text-sm text-foreground-muted"
            accessibilityLiveRegion="polite"
          >
            {gt`Loading voices…`}
          </Text>
        ) : typeof catalog === "string" ? (
          <ListActionRow
            label={gt`Retry`}
            onPress={retry}
            detail={
              catalog === "old-server"
                ? gt`Update the environment to browse voices.`
                : gt`Could not load voices.`
            }
          />
        ) : !catalog.configured ? (
          <>
            <Text className="px-4 py-3 text-sm text-foreground-muted">
              {credential === "legacy-speech"
                ? gt`This environment has no shared ElevenLabs dictation key.`
                : gt`This environment has no read-aloud API key.`}
            </Text>
            <ListActionRow label={gt`Retry`} onPress={retry} />
          </>
        ) : catalog.voices.length === 0 ? (
          <ListActionRow
            label={gt`Retry`}
            detail={gt`This account returned no voices.`}
            onPress={retry}
          />
        ) : null}
        {showPicker && ready && catalog.voices.length > 0 && (
          <ListActionRow label={gt`Refresh`} disabled={keyState === "saving"} onPress={retry} />
        )}
        {pending && ready && selection.voice && (
          <ListActionRow
            label={gt`Use this voice`}
            disabled={saving || keyState === "saving"}
            onPress={() => onSelect(selection)}
          />
        )}
        {pending ? <ListActionRow label={gt`Cancel`} disabled={saving} onPress={onCancel} /> : null}
        {(playing || (ready && !pending && selection.voice)) && (
          <ListActionRow
            label={playing ? gt`Stop preview` : gt`Play preview`}
            disabled={!playing && (saving || keyState === "saving")}
            onPress={() => {
              if (playing) readAloudController.stop();
              else if (prepared)
                readVoiceCatalogSample(
                  prepared,
                  selection,
                  gt`This is T3 Code. Your agent’s response is ready to read aloud.`,
                  speed,
                  getLocale(),
                );
            }}
          />
        )}
        {preview && playback.error && (
          <Text accessibilityRole="alert" className="px-4 py-3 text-sm text-danger">
            {playback.error}
          </Text>
        )}
      </ListSection>
      {showPicker && ready && catalog.voices.length > 0 && (
        <CatalogPicker
          items={catalog.voices}
          value={selection.voice}
          disabled={saving || keyState === "saving"}
          searchLabel={gt`Search voices`}
          placeholder={gt`Search voices`}
          empty={gt`No matching voices.`}
          showAllLabel={(count) =>
            gt`${plural({ count }, { one: part`Show all ${{ count }} voices`, other: part`Show all ${{ count }} voices` })}`
          }
          describe={(voice) => {
            const description =
              provider === "gemini" ? geminiVoiceDescriptions.get(voice.id) : undefined;
            return description ? messages(description) : voice.description;
          }}
          onChange={(voice) => {
            setBrowse(false);
            if (voice.id !== selection.voice || pending)
              onSelect(
                selection.provider === "elevenlabs"
                  ? { ...selection, credential, voice: voice.id }
                  : { ...selection, voice: voice.id },
              );
          }}
        />
      )}
      {prepared &&
        credential === "tts" &&
        catalog &&
        catalog !== "old-server" &&
        (canManage || (typeof catalog === "object" && !ready)) && (
          <ListSection title={apiKeyLabel}>
            {canManage && ready && !manage ? (
              <ListActionRow
                label={gt`Manage server key`}
                detail={gt`API key saved`}
                onPress={() => setManage(true)}
              />
            ) : canManage && keyInput?.prepared !== prepared && keyState === null ? (
              <ListActionRow
                label={ready ? gt`Replace saved API key` : apiKeyLabel}
                detail={ready ? gt`API key saved` : undefined}
                onPress={() => setKeyInput({ prepared, text: "" })}
              />
            ) : canManage ? (
              <>
                <View className="px-4 py-3">
                  <TextInput
                    accessibilityLabel={apiKeyLabel}
                    autoCapitalize="none"
                    autoComplete="off"
                    autoCorrect={false}
                    textContentType="none"
                    importantForAutofill="no"
                    secureTextEntry
                    editable={keyState !== "saving"}
                    value={keyDraft}
                    onChangeText={(text) => setKeyInput({ prepared, text })}
                    className="rounded-lg border border-border-subtle px-3 py-2 text-foreground"
                  />
                </View>
                <ListActionRow
                  label={keyState === "saving" ? gt`Saving read-aloud settings…` : gt`Save API key`}
                  disabled={keyState === "saving" || !isApiKey(keyDraft.trim())}
                  onPress={() => void writeKey(keyDraft.trim())}
                />
                {ready && (
                  <ListActionRow
                    label={gt`Clear API key`}
                    tone="danger"
                    disabled={keyState === "saving"}
                    onPress={() =>
                      Dialog.confirm({
                        title: gt`Clear the read-aloud API key?`,
                        message: gt`Read aloud with this key will stop working in this environment.`,
                        confirmText: gt`Clear API key`,
                        destructive: true,
                        onConfirm: () => void writeKey(null),
                      })
                    }
                  />
                )}
                <ListActionRow
                  label={gt`Cancel`}
                  disabled={keyState === "saving"}
                  onPress={() => {
                    setKeyInput(undefined);
                    setKeyWrite(undefined);
                    setManage(false);
                  }}
                />
                {keyState === "failed" && (
                  <Text accessibilityRole="alert" className="px-4 py-3 text-sm text-danger">
                    {gt`Could not save the API key.`}
                  </Text>
                )}
              </>
            ) : !ready && typeof catalog === "object" ? (
              <Text className="px-4 py-3 text-sm text-foreground-muted">
                {gt`Ask an environment administrator to add the read-aloud key.`}
              </Text>
            ) : null}
          </ListSection>
        )}
    </>
  );
}
