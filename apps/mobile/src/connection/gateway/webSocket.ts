import * as Socket from "effect/socket/Socket";
import * as Layer from "effect/Layer";
import * as Effect from "effect/Effect";
import * as GatewayRegistry from "./registry";

type AndroidWebSocket = new (
  url: string,
  protocols?: string | string[],
  options?: { headers?: Readonly<Record<string, string>> },
) => WebSocket;

export const layerGatewayWebSocketConstructor = (getConstructor: () => AndroidWebSocket) =>
  Layer.effect(
    Socket.WebSocketConstructor,
    Effect.gen(function* () {
      const gatewayAuth = yield* GatewayRegistry.GatewayRegistry;
      return (url, options) => {
        const Constructor = getConstructor();
        if (typeof options === "string" || Array.isArray(options)) {
          return new Constructor(url, options, { headers: gatewayAuth.headers(url) });
        }
        return new Constructor(url, options?.protocols, {
          headers: { ...options?.headers, ...gatewayAuth.headers(url) },
        });
      };
    }),
  );
