// fork(gateway-auth): bind the shared contract to the mobile message resolver.
import type { GatewayAuth as SharedGatewayAuth } from "@t3tools/gateway-auth-core/client/contract";
import type { Msg } from "gt-react-native";

export { secureOrigin } from "@t3tools/gateway-auth-core/core";
export type GatewayAuth = SharedGatewayAuth<Msg | string>;
