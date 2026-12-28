import {
  type OrchestratorMcpEnvironmentLinkInput,
  OrchestratorMcpFailure,
} from "@t3tools/contracts/orchestratorMcp";
import {
  type PeerLinkGateway,
  type PeerLinkRequestAnswerInput,
  PeerLinkRequestError,
} from "@t3tools/contracts/peerLink";
import * as Effect from "effect/Effect";

import { peerLinkGatewayOrigin } from "./PeerLinkGateway.ts";

export const requestTarget = (input: OrchestratorMcpEnvironmentLinkInput) => {
  const url =
    input.gateway === "cloudflare-access" && input.url !== undefined
      ? peerLinkGatewayOrigin(input.url)
      : input.url;
  if (url === null) {
    return Effect.fail(
      new OrchestratorMcpFailure({
        code: "invalid_request",
        message:
          "Give a single HTTPS address without credentials, query, or fragment for Cloudflare Access.",
      }),
    );
  }
  return Effect.succeed(url);
};

export const checkRetry = (
  existing: PeerLinkGateway | undefined,
  requested: PeerLinkGateway | undefined,
) =>
  (existing ?? "direct") === (requested ?? "direct")
    ? Effect.void
    : Effect.fail(
        new OrchestratorMcpFailure({
          code: "invalid_request",
          message: "Use a new clientRequestId to ask for a different gateway.",
        }),
      );

export const checkAnswer = (
  gateway: PeerLinkGateway | undefined,
  answer: PeerLinkRequestAnswerInput["answer"],
) =>
  gateway === "cloudflare-access" &&
  (answer.type === "use-existing" || (answer.type === "link" && answer.gateway !== gateway))
    ? Effect.fail(new PeerLinkRequestError({ reason: "gateway_confirmation_required" }))
    : Effect.void;

export const linkFailure = (gateway: PeerLinkGateway | undefined, message: string) =>
  gateway === "cloudflare-access"
    ? Effect.fail(new PeerLinkRequestError({ reason: "gateway_link_failed", detail: message }))
    : Effect.succeed({ linkStatus: "failed" as const, failure: message });
