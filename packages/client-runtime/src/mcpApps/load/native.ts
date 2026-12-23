import * as Predicate from "effect/Predicate";
import type { McpAppHost } from "../host.ts";
import type { McpAppLoadFailure } from "./core.ts";
import { traceMcpAppLoad, watchMcpAppInitialization } from "./watch.ts";

export function bindNativeMcpAppLoad(options: {
  readonly secret: string;
  readonly readOnly: boolean;
  readonly host: McpAppHost;
  readonly enableRelayActions: () => void;
  readonly setUserActive: (active: boolean) => void;
  readonly onStop: (reason: McpAppLoadFailure) => void;
  readonly diagnostics?: boolean;
}) {
  let live = true;
  let initialized = false;
  let actionsRequested = false;
  let shellLoaded = false;

  const trace = (stage: Parameters<typeof traceMcpAppLoad>[0]) => {
    if (options.diagnostics) traceMcpAppLoad(stage);
  };
  const dispose = () => {
    live = false;
    initialization.dispose();
    options.host.dispose();
  };
  const stop = (reason: McpAppLoadFailure) => {
    if (!live) return;
    dispose();
    trace(reason);
    options.onStop(reason);
  };
  const initialization = watchMcpAppInitialization(stop);
  trace("asset-issued");

  return {
    shellLoaded() {
      if (!live || shellLoaded) return;
      shellLoaded = true;
      trace("shell-loaded");
    },
    initialized() {
      if (!live) return;
      initialized = true;
      initialization.dispose();
      trace("initialized");
    },
    receive(data: string) {
      if (!live) return;
      let envelope: unknown;
      try {
        envelope = JSON.parse(data);
      } catch {
        return;
      }
      if (!Predicate.isObject(envelope) || envelope.secret !== options.secret) return;
      const message = envelope.message;
      if (Predicate.isObject(message)) {
        switch (message.t3) {
          case "loaded":
            trace("loaded");
            return;
          case "linked":
            trace("linked");
            initialization.linked();
            return;
          case "navigated":
          case "link":
          case "link-timeout":
          case "load-timeout":
            stop(message.t3);
            return;
        }
      }
      options.setUserActive(envelope.active === true);
      try {
        options.host.receive(
          message,
          !options.readOnly || (actionsRequested && envelope.actions === true),
        );
      } finally {
        options.setUserActive(false);
      }
    },
    enableActions() {
      if (!live || !initialized || actionsRequested) return false;
      actionsRequested = true;
      options.enableRelayActions();
      return true;
    },
    stop,
    dispose,
  };
}
