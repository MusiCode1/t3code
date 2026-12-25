import { sessionDeniesScope } from "@t3tools/client-runtime/state/session";
import { AuthOrchestrationOperateScope, realtimeVoiceTransport } from "@t3tools/contracts";
import * as Option from "effect/Option";
import { Atom } from "effect/reactivity";
import { Platform } from "react-native";

import { environmentCatalog } from "../../../connection/catalog";
import { environmentPresentations } from "../../../state/presentation";
import { environmentSession, sessionHasScope } from "../../../state/session";
import { environmentShell } from "../../../state/shell";
import { environmentThreadShells } from "../../../state/threads";
import { supportsLiveVoiceTransport } from "../core/pcmRealtimeVoice";
import { hasAndroidPcmVoice } from "../io/androidPcmVoice";
import { assistantEnvironmentStatus } from "./assistantTarget";

export const assistantDestinationsAtom = Atom.make((get) => {
  const { isReady } = get(environmentCatalog.catalogValueAtom);
  const presentations = get(environmentPresentations.presentationsAtom);
  const providers = get(environmentPresentations.providersByEnvironmentAtom);
  const statuses = new Map(
    [...presentations]
      .filter(([, presentation]) => presentation.entry.enabled !== false)
      .map(([id, presentation]) => {
        const session = get(environmentSession.sessionStateAtom(id));
        const shell = get(environmentShell.stateValueAtom(id));
        return [
          id,
          assistantEnvironmentStatus({
            phase: presentation.connection.phase,
            authorized: sessionHasScope(session, AuthOrchestrationOperateScope),
            denied: sessionDeniesScope(session, AuthOrchestrationOperateScope),
            synchronized: shell.status === "live",
            configured: presentation.serverConfig !== null,
            failed: Option.isSome(shell.error) || session._tag === "Failure",
          }),
        ] as const;
      }),
  );
  const targets = get(environmentThreadShells.threadShellsAtom).flatMap((thread) => {
    const environment = presentations.get(thread.environmentId);
    if (
      statuses.get(thread.environmentId) !== "ready" ||
      !environment?.serverConfig ||
      thread.archivedAt ||
      thread.deletedAt ||
      thread.delegatedFrom
    ) {
      return [];
    }
    const config = environment.serverConfig;
    return [
      {
        environmentId: thread.environmentId,
        threadId: thread.id,
        title: thread.title,
        environmentLabel: environment.entry.target.label,
        blocked: thread.hasPendingApprovals || thread.hasPendingUserInput,
        read:
          config.environment.capabilities.cloudVoiceSynthesis === true &&
          config.runDispatchProvenance === true,
        live:
          providers.get(thread.environmentId)?.some(
            (provider) =>
              provider.instanceId === thread.modelSelection.instanceId &&
              supportsLiveVoiceTransport(
                realtimeVoiceTransport(config.environment.capabilities, provider.driver),
                {
                  isAndroid: Platform.OS === "android",
                  hasPcmEngine: hasAndroidPcmVoice,
                },
              ),
          ) === true,
      },
    ];
  });
  return { isReady, statuses, targets };
});
