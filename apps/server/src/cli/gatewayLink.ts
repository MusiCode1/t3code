import type { AuthMcpClientAccess } from "@t3tools/contracts/auth";
import { PeerLinkGateway } from "@t3tools/contracts/peerLink";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Flag from "effect/cli/Flag";
import * as Prompt from "effect/cli/Prompt";

import * as ServerEnvironment from "../environment/ServerEnvironment.ts";

export const flags = {
  gateway: Flag.Literals("gateway", PeerLinkGateway.literals).pipe(
    Flag.withDescription(
      "How the linking server reaches the target. Cloudflare Access requires server authorization.",
    ),
    Flag.withDefault("direct" as const),
  ),
  yes: Flag.Boolean("yes").pipe(
    Flag.withDescription("Approve a Cloudflare Access link without prompting."),
    Flag.withDefault(false),
  ),
};

export const label = (gateway: PeerLinkGateway | undefined) =>
  gateway === "cloudflare-access" ? ", Cloudflare Access" : "";

class ApprovalRequired extends Schema.TaggedError<ApprovalRequired>()("ApprovalRequired", {
  detail: Schema.String,
}) {}

type Target = { readonly line: number; readonly url: string };

export const makeConfirm = (name: (entry: Target) => string) =>
  Effect.fn("environment.confirmGatewayLink")(function* (
    input: string | ReadonlyArray<Target>,
    options: {
      readonly gateway: PeerLinkGateway;
      readonly yes: boolean;
      readonly access: AuthMcpClientAccess;
    },
    readsStdin = false,
  ) {
    if (options.gateway !== "cloudflare-access") return true;
    const targets = typeof input === "string" ? [name({ line: 1, url: input })] : input.map(name);
    if (targets.length === 0) return true;
    const environment = yield* ServerEnvironment.ServerEnvironment;
    const local = yield* environment.getDescriptor;
    yield* Console.log(
      `Grant ${local.label} (${local.environmentId}) ${options.access} access via Cloudflare Access to ${targets.join(", ")}.`,
    );
    if (options.yes) return true;
    if (readsStdin || !process.stdin.isTTY || !process.stdout.isTTY) {
      return yield* new ApprovalRequired({
        detail: "Review the server, targets, and access above, then rerun with --yes to approve.",
      });
    }
    const confirmed = yield* Prompt.run(
      Prompt.Confirm({ message: "Approve this link?", initial: false }),
    ).pipe(Effect.catchTags({ QuitError: () => Effect.succeed(false) }));
    if (!confirmed) yield* Console.log("Link cancelled.");
    return confirmed;
  });
