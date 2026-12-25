// fork(gateway-auth): Choose the desktop bridge or the browser's own Access sign-in.
import { webGatewayAccess } from "@t3tools/gateway-auth-web";

import { isHostedStaticApp } from "../hostedPairing";

/** Undefined where no gateway sign-in can work, such as the hosted app on another site. */
export function gatewayAccess() {
  if (window.desktopBridge !== undefined) return window.desktopBridge.gatewayAccess;
  return window.isSecureContext && location.protocol === "https:" && !isHostedStaticApp()
    ? webGatewayAccess
    : undefined;
}
