#!/usr/bin/env node
import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Effect from "effect/Effect";
import * as Command from "effect/cli/Command";
import { checkGateway } from "./lib/forkRegistry.ts";

if (import.meta.main) {
  Command.run(
    Command.make("check-gateway-auth", {}, () => checkGateway()),
    {
      version: "0.0.0",
    },
  ).pipe(Effect.provide(NodeServices.layer), NodeRuntime.runMain);
}
