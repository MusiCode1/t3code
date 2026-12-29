import type { ComponentProps } from "react";
import { useLocale } from "gt-react";
import { connectionRoutes, routeHttpBaseUrl } from "@t3tools/client-runtime/connection";
import { Button } from "../ui/button";
import type { EnvironmentPresentation } from "~/state/environments";
import { useAtomCommand } from "../../state/use-atom-command";
import { environmentCatalog } from "~/connection/catalog";
// fork(gateway-auth): Renew Access for saved HTTPS routes.
import { GatewayAccessAction } from "@t3tools/gateway-auth-electron/renderer";
import { gatewayAccess } from "../../connection/gatewayAccess";
import { connectPairing } from "~/connection/onboarding";

function GatewayActionButton(
  props: Pick<ComponentProps<typeof Button>, "children" | "disabled" | "onClick">,
) {
  return <Button variant="outline" size="xs" {...props} />;
}

export function SavedGatewayActions({
  environment,
  authenticationFailed,
}: {
  environment: EnvironmentPresentation;
  authenticationFailed: boolean;
}) {
  const { environmentId, entry } = environment;
  const retryNow = useAtomCommand(environmentCatalog.retryNow);
  const gatewayPairing = useAtomCommand(connectPairing, { reportFailure: false });
  const locale = useLocale();
  const access = gatewayAccess();
  if (!access || !entry.enabled || environment.connection.phase === "unsupported") return null;
  const gatewayUrls = Array.from(
    new Set(
      connectionRoutes(entry).flatMap((route) =>
        route.target._tag === "BearerConnectionTarget" ? (routeHttpBaseUrl(route) ?? []) : [],
      ),
    ),
  );
  return gatewayUrls.map((url) => (
    <GatewayAccessAction
      key={url}
      access={access}
      locale={locale}
      url={url}
      reconnect
      connected={environment.connection.phase === "connected"}
      authenticationFailed={authenticationFailed}
      button={GatewayActionButton}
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
