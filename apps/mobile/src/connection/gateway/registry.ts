// fork(gateway-auth): expose a single registry service to the mobile runtime.
import { createGatewayRegistry } from "@t3tools/gateway-auth-core/client/registry";
import * as Context from "effect/Context";
import type { Msg } from "gt-react-native";

export { createGatewayRegistry };

export class GatewayRegistry extends Context.Service<
  GatewayRegistry,
  ReturnType<typeof createGatewayRegistry<Msg | string>>
>()("@t3tools/mobile/connection/gateway/registry/GatewayRegistry") {}
