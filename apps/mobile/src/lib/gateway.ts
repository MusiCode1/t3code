import type { File as ExpoFile } from "expo-file-system";
import { msg } from "gt-react-native";
import * as Layer from "effect/Layer";

import { m } from "../i18n/messages";
import { accessHandoffNative } from "../connection/accessHandoffNative";
import { createCloudflareAccess } from "../connection/gateway/cloudflareAccess";
import { createGatewayFetch } from "../connection/gateway/fetch";
import { GatewayRegistry, createGatewayRegistry } from "../connection/gateway/registry";

// Own the native credentials once at the application boundary. UI callbacks and
// the Effect transports share the same registry.
export const gatewayAuth = createGatewayRegistry([createCloudflareAccess(accessHandoffNative)]);
export const layerGateway = Layer.succeed(GatewayRegistry, gatewayAuth);
export const { gateway: gatewayFetch, environment: environmentFetch } =
  createGatewayFetch(gatewayAuth);

export async function downloadEnvironmentFile(url: string, file: ExpoFile, signal: AbortSignal) {
  if (Object.keys(await gatewayAuth.loadHeaders(url)).length === 0) {
    const { File } = await import("expo-file-system");
    await File.downloadFileAsync(url, file, { signal });
    return;
  }
  const response = await gatewayFetch(url, { signal });
  if (!response.ok || response.body === null) {
    throw new Error(m(msg("The file could not be downloaded.")));
  }
  await response.body.pipeTo(file.writableStream(), { signal });
}
