import * as CloudflareAccess from "@t3tools/gateway-auth-cloudflare/server/driver";
import {
  cloudflareAccessCallback,
  legacyHandoff,
} from "@t3tools/gateway-auth-cloudflare/shared/definition";
import * as HandoffHttp from "@t3tools/gateway-auth-core/server/handoff-http";
import * as ExternalIdentity from "@t3tools/gateway-auth-core/server/identity";

export const layerExternalIdentity = ExternalIdentity.layer([CloudflareAccess.fromConfig]);

export const handoffRoutes = <PairError>(
  options: Pick<HandoffHttp.RouteOptions<PairError>, "requestUrl" | "issuePairingCredential">,
) => HandoffHttp.layer({ ...options, callback: cloudflareAccessCallback, legacy: legacyHandoff });
