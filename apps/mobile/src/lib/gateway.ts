import type { File as ExpoFile } from "expo-file-system";
import { getMessages, msg } from "gt-react-native";
import * as Layer from "effect/Layer";

import { accessHandoffNative } from "../connection/accessHandoffNative";
// fork(gateway-auth): supply the Android transport and the application's message resolver.
import { createCloudflareAccess } from "@t3tools/gateway-auth-cloudflare/client/driver";
import { createGatewayRegistry } from "@t3tools/gateway-auth-core/client/registry";
import {
  forgetClientCertificate,
  hasClientCertificateBinding,
} from "@t3tools/gateway-auth-react-native/client-certificate";
import { cloudflareAccessMessages } from "@t3tools/gateway-auth-react-native/messages";
import { createGatewayFetch } from "@t3tools/gateway-auth-react-native/fetch";
import { GatewayRegistry } from "../connection/gateway/registry";
import type { Msg } from "gt-react-native";

// Own the native credentials once at the application boundary. UI callbacks and
// the Effect transports share the same registry.
export const gatewayAuth = createGatewayRegistry<Msg | string>(
  [createCloudflareAccess(accessHandoffNative, cloudflareAccessMessages)],
  async (input, options) => {
    const { fetch } = await import("expo/fetch");
    return fetch(input, options);
  },
);
export const layerGateway = Layer.succeed(GatewayRegistry, gatewayAuth);
export const { gateway: gatewayFetch, environment: environmentFetch } =
  createGatewayFetch(gatewayAuth);

export function probeGatewayTransport(url: string) {
  return gatewayAuth.probe(url, {
    tryTransportWithExpiredSession: hasClientCertificateBinding(url),
  });
}

export { hasClientCertificateBinding };

export const probeGatewayForPairing = probeGatewayTransport;

export async function forgetGatewayAuthorization(url: string) {
  await Promise.all([gatewayAuth.forget(url), forgetClientCertificate(url)]);
}

export async function downloadEnvironmentFile(url: string, file: ExpoFile, signal: AbortSignal) {
  if (
    !hasClientCertificateBinding(url) &&
    Object.keys(await gatewayAuth.loadHeaders(url)).length === 0
  ) {
    const { File } = await import("expo-file-system");
    await File.downloadFileAsync(url, file, { signal });
    return;
  }
  const response = await gatewayFetch(url, { signal });
  if (!response.ok || response.body === null) {
    throw new Error((await getMessages())(msg("The file could not be downloaded.")));
  }
  await response.body.pipeTo(file.writableStream(), { signal });
}
