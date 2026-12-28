import type { ConnectionRoute } from "@t3tools/client-runtime/connection";
import { gatewayRouteOrigin } from "../../connection/gateway/environment";
import { GatewayClientCertificateActions } from "../connection/GatewayClientCertificateActions";

export function routeCertificateActions(
  routes: ReadonlyArray<ConnectionRoute>,
  editing: boolean,
  onChange: () => void,
) {
  const shownOrigins = new Set<string>();
  return routes.map((route) => {
    const origin = gatewayRouteOrigin(route);
    if (editing || origin === null || shownOrigins.has(origin)) return null;
    shownOrigins.add(origin);
    return (
      <GatewayClientCertificateActions
        key={origin}
        origin={origin}
        className="px-4 pb-3"
        onChange={onChange}
      />
    );
  });
}
