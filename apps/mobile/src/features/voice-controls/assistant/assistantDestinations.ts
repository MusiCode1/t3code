import { sessionDeniesScope } from "@t3tools/client-runtime/state/session";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import * as Option from "effect/Option";
import * as Atom from "effect/reactivity/Atom";

import { environmentCatalog } from "../../../connection/catalog";
import { environmentPresentations } from "../../../state/presentation";
import { environmentSession, sessionHasScope } from "../../../state/session";
import { environmentShell } from "../../../state/shell";
import { environmentThreadShells } from "../../../state/threads";
import { resolveLiveVoiceTransport } from "@t3tools/client-runtime/voice-controls/voiceCall";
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
          providers
            .get(thread.environmentId)
            ?.some(
              (provider) =>
                provider.instanceId === thread.modelSelection.instanceId &&
                resolveLiveVoiceTransport(
                  config.environment.capabilities,
                  provider.driver,
                  hasAndroidPcmVoice,
                ) !== undefined,
            ) === true,
      },
    ];
  });
  return { isReady, statuses, targets };
});
