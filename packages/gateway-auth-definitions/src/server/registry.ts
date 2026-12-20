import * as CloudflareAccess from "@t3tools/gateway-auth-cloudflare/server/driver";
import {
  cloudflareAccessCallback,
  cloudflareAccessId,
  legacyHandoff,
} from "@t3tools/gateway-auth-cloudflare/shared/definition";
import * as HandoffHttp from "@t3tools/gateway-auth-core/server/handoff-http";
import * as ExternalIdentity from "@t3tools/gateway-auth-core/server/identity";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

const pairingProviders = [
  {
    subject: cloudflareAccessId,
    enabled: CloudflareAccess.settingsFromConfig.pipe(
      Effect.map((settings) => settings !== undefined),
    ),
  },
];

interface GatewayPairingPolicy {
  readonly renewableSubjects: ReadonlySet<string>;
  readonly disabledSubjects: ReadonlySet<string>;
}

export const GatewayPairingPolicy = Context.Reference<GatewayPairingPolicy>(
  "@t3tools/gateway-auth-definitions/server/GatewayPairingPolicy",
  { defaultValue: () => ({ renewableSubjects: new Set(), disabledSubjects: new Set() }) },
);

export const layerGatewayPairingPolicy = Layer.effect(
  GatewayPairingPolicy,
  Effect.gen(function* () {
    const renewableSubjects = new Set<string>();
    const disabledSubjects = new Set<string>();
    for (const provider of pairingProviders) {
      const subjects = (yield* provider.enabled) ? renewableSubjects : disabledSubjects;
      subjects.add(provider.subject);
    }
    return { renewableSubjects, disabledSubjects };
  }),
);

export const layerExternalIdentity = ExternalIdentity.layer([CloudflareAccess.fromConfig]);

export const handoffRoutes = <PairError>(
  options: Pick<HandoffHttp.RouteOptions<PairError>, "requestUrl" | "issuePairingCredential">,
) => HandoffHttp.layer({ ...options, callback: cloudflareAccessCallback, legacy: legacyHandoff });
