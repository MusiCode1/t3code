// fork(gateway-auth): Adapt the gateway Access action to web pairing and renewal.
import { type ConnectionRoute, routeHttpBaseUrl } from "@t3tools/client-runtime/connection";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { GatewayAccessAction } from "@t3tools/gateway-auth-electron/renderer";
import { useLocale } from "gt-react";
import type { ComponentProps } from "react";

import { gatewayAccess } from "../../connection/gatewayAccess";
import { connectPairing } from "../../connection/onboarding";
import { useAtomCommand } from "../../state/use-atom-command";
import { Button } from "../ui/button";

function GatewayActionButton(
  props: Pick<ComponentProps<typeof Button>, "children" | "disabled" | "onClick">,
) {
  return <Button variant="outline" size="xs" {...props} />;
}

export function ConnectionGatewayAccessAction(
  props: Omit<ComponentProps<typeof GatewayAccessAction>, "access" | "locale" | "button">,
) {
  const locale = useLocale();
  return (
    <GatewayAccessAction
      {...props}
      access={gatewayAccess()}
      locale={locale}
      button={GatewayActionButton}
    />
  );
}

export function SavedGatewayAccessActions({
  routes,
  enabled,
  connected,
  authenticationFailed,
  environmentId,
  retryNow,
}: {
  readonly routes: ReadonlyArray<ConnectionRoute>;
  readonly enabled: boolean;
  readonly connected: boolean;
  readonly authenticationFailed: boolean;
  readonly environmentId: EnvironmentId;
  readonly retryNow: (id: EnvironmentId) => Promise<unknown>;
}) {
  const gatewayPairing = useAtomCommand(connectPairing, { reportFailure: false });
  const locale = useLocale();
  const access = gatewayAccess();
  if (access === undefined || !enabled) return null;
  const urls = new Set(
    routes.flatMap((route) =>
      route.target._tag === "BearerConnectionTarget" ? (routeHttpBaseUrl(route) ?? []) : [],
    ),
  );
  return Array.from(urls, (url) => (
    <GatewayAccessAction
      key={url}
      access={access}
      locale={locale}
      button={GatewayActionButton}
      url={url}
      reconnect
      connected={connected}
      authenticationFailed={authenticationFailed}
      onConnect={async (gatewayAttemptId) => {
        const result = await gatewayPairing({
          gatewayAttemptId,
          expectedEnvironmentId: environmentId,
        });
        if (result._tag === "Failure") return false;
        await retryNow(environmentId);
        return true;
      }}
    />
  ));
}
