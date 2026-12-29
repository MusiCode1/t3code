#!/usr/bin/env node
import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Command from "effect/cli/Command";
import * as Flag from "effect/cli/Flag";
import { checkRegistry } from "./lib/forkRegistry.ts";

if (import.meta.main) {
  Command.run(
    Command.make(
      "check-fork-registry",
      { upstream: Flag.String("upstream").pipe(Flag.optional) },
      ({ upstream }) => checkRegistry(Option.getOrUndefined(upstream)),
    ),
    { version: "0.0.0" },
  ).pipe(Effect.provide(NodeServices.layer), NodeRuntime.runMain);
}
