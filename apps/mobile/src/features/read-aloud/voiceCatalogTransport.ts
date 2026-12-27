import type { PreparedConnection } from "@t3tools/client-runtime/connection";
import {
  consumeCloudTtsCatalogAudio,
  consumeCloudTtsStream,
  getCloudTtsVoiceCatalog,
  synthesizeCloudTts,
  updateCloudTtsCatalogKey,
} from "@t3tools/client-runtime/voice-input";
import { AuthOrchestrationOperateScope, AuthSettingsWriteScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { CloudTtsConfiguration } from "@t3tools/contracts/cloudTts";
import * as Option from "effect/Option";
import * as Atom from "effect/reactivity/Atom";
import { uuidv4 } from "../../lib/uuid";
import { appAtomRegistry } from "../../state/atom-registry";
import { environmentSession, readEnvironmentScope } from "../../state/session";
import { runSpeech } from "../voice-input/voiceDestination";
import { ReadAloudFailure } from "./readAloudFailure";
import type { CatalogVoice } from "./voiceCatalogSelection";

export const voiceCatalogCredentialRevision = Atom.family((environmentId: EnvironmentId) =>
  Atom.make(0).pipe(Atom.keepAlive, Atom.withLabel(`voice:catalog:credential:${environmentId}`)),
);

function connectionAllows(
  prepared: PreparedConnection,
  scope: typeof AuthSettingsWriteScope | typeof AuthOrchestrationOperateScope,
) {
  const { environmentId } = prepared;
  return (
    Option.getOrNull(
      appAtomRegistry.get(environmentSession.preparedConnectionValueAtom(environmentId)),
    ) === prepared && readEnvironmentScope(environmentId, scope)
  );
}

export async function loadVoiceCatalog(
  prepared: PreparedConnection,
  provider: CatalogVoice["provider"],
  credential: CatalogVoice["credential"],
  signal: AbortSignal,
) {
  const allowed = () => connectionAllows(prepared, AuthOrchestrationOperateScope);
  if (!allowed()) throw new ReadAloudFailure("authorization");
  const result = await runSpeech(
    getCloudTtsVoiceCatalog(prepared, provider, credential, allowed),
    signal,
    allowed,
  );
  signal.throwIfAborted();
  if (!allowed()) throw new ReadAloudFailure("authorization");
  return result;
}

export async function setVoiceCatalogKey(
  prepared: PreparedConnection,
  provider: CatalogVoice["provider"],
  key: string | null,
  signal?: AbortSignal,
) {
  const allowed = () => connectionAllows(prepared, AuthSettingsWriteScope);
  if (!allowed()) throw new ReadAloudFailure("authorization");
  await runSpeech(updateCloudTtsCatalogKey(prepared, provider, key, allowed), signal, allowed);
  const revision = voiceCatalogCredentialRevision(prepared.environmentId);
  appAtomRegistry.set(revision, appAtomRegistry.get(revision) + 1);
}

export function streamCatalogAudio(
  prepared: PreparedConnection,
  voice: CatalogVoice,
  text: string,
  signal: AbortSignal,
  canSend: () => boolean,
  append: (bytes: Uint8Array) => Promise<void>,
) {
  const allowed = () => canSend() && connectionAllows(prepared, AuthOrchestrationOperateScope);
  return runSpeech(
    consumeCloudTtsCatalogAudio(
      prepared,
      { ...voice, text, requestId: uuidv4() },
      signal,
      allowed,
      append,
    ),
    signal,
    allowed,
  );
}

export function streamLegacyServerAudio(
  prepared: PreparedConnection,
  configuration: CloudTtsConfiguration,
  text: string,
  signal: AbortSignal,
  allowed: () => boolean,
  append: (bytes: Uint8Array) => Promise<void>,
) {
  if (!configuration.voiceId) throw new ReadAloudFailure("configuration");
  return runSpeech(
    consumeCloudTtsStream(
      prepared,
      {
        provider: configuration.provider,
        voiceId: configuration.voiceId,
        text,
        requestId: uuidv4(),
      },
      signal,
      allowed,
      append,
    ),
    signal,
    allowed,
  );
}

export function bufferLegacyServerAudio(
  prepared: PreparedConnection,
  text: string,
  signal: AbortSignal,
  allowed: () => boolean,
) {
  return runSpeech(synthesizeCloudTts(prepared, text, allowed), signal, allowed);
}

export async function bufferCatalogAudio(
  prepared: PreparedConnection,
  voice: CatalogVoice,
  text: string,
  signal: AbortSignal,
  canSend: () => boolean,
) {
  const parts: Uint8Array[] = [];
  let size = 0;
  await streamCatalogAudio(prepared, voice, text, signal, canSend, (bytes) => {
    parts.push(bytes);
    size += bytes.byteLength;
    return Promise.resolve();
  });
  const result = new Uint8Array(size);
  let offset = 0;
  for (const bytes of parts) {
    result.set(bytes, offset);
    offset += bytes.byteLength;
  }
  return result;
}
