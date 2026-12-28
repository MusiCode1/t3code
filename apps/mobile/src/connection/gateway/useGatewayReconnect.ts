import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { msg, useMessages } from "gt-react-native";

import * as Dialog from "../../components/ui/Dialog";
import { buildPairingUrl } from "../../features/connection/pairing";
import { appAtomRegistry } from "../../state/atom-registry";
import { environmentPresentations } from "../../state/presentation";
import { environmentSession } from "../../state/session";
import { approveGatewayCode } from "./approveCode";
import { preparedGatewayUrl, reconnectEnvironmentGateway } from "./environment";

export function useGatewayReconnect(
  pairEnvironment: (
    pairingUrl: string,
    environmentId: EnvironmentId,
  ) => Promise<{ readonly ok: boolean }>,
  retryEnvironment: (environmentId: EnvironmentId) => Promise<unknown>,
) {
  const m = useMessages();
  const reconnect = async (environmentId: EnvironmentId) => {
    const presentation = appAtomRegistry.get(
      environmentPresentations.presentationAtom(environmentId),
    );
    const connectedUrl = preparedGatewayUrl(
      appAtomRegistry.get(environmentSession.preparedConnectionValueAtom(environmentId)),
    );
    const handled = await reconnectEnvironmentGateway(
      {
        entry: presentation?.entry ?? null,
        connected: presentation?.connection.phase === "connected",
        connectedUrl,
      },
      {
        approveCode: approveGatewayCode,
        pair: async (origin, credential) => {
          const result = await pairEnvironment(buildPairingUrl(origin, credential), environmentId);
          if (!result.ok) throw new Error("Gateway pairing was refused");
          return result;
        },
        onSignInError: (provider) => Dialog.alert(m(provider.messages.error)),
      },
    );
    if (!handled) await retryEnvironment(environmentId);
  };
  return (environmentId: EnvironmentId) =>
    reconnect(environmentId).catch(() => {
      Dialog.alert(m(msg("Failed to pair with the environment.")));
    });
}
