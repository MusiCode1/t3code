// fork(gateway-auth): Attach gateway headers through the React Native WebSocket constructor.
import { layerGatewayWebSocketConstructor } from "../connection/gateway/webSocket";

export const supportsHeaders = true;
export const layer = layerGatewayWebSocketConstructor(() => WebSocket);
