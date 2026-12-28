import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import * as SchemaIssue from "effect/SchemaIssue";

export const fields = {
  browserMode: Config.schema(Schema.Literals(["auto", "remote-only"]), "T3CODE_BROWSER_MODE").pipe(
    Config.withDefault("auto"),
  ),
  remoteBrowserDevHost: Config.String("T3CODE_CDP_DEV_HOST").pipe(
    Config.mapEffect((host) => {
      const url = URL.parse(`http://${host}`);
      return url && host === url.hostname && !url.port
        ? Effect.succeed(host)
        : Effect.fail(
            new Config.ConfigError(
              new Schema.SchemaError(
                new SchemaIssue.InvalidValue({
                  message: "T3CODE_CDP_DEV_HOST requires a hostname or IP address.",
                }),
              ),
            ),
          );
    }),
    Config.option,
    Config.map(Option.getOrUndefined),
  ),
  remoteBrowserTabOrigins: Config.String("T3CODE_CDP_TAB_ORIGINS").pipe(
    Config.withDefault(""),
    Config.mapEffect((value) => {
      const origins = value
        .split(",")
        .map((part) => part.trim())
        .filter(Boolean);
      return (origins.length === 1 && origins[0] === "*") ||
        origins.every((origin) => {
          const url = URL.parse(origin);
          return url && ["http:", "https:"].includes(url.protocol) && origin === url.origin;
        })
        ? Effect.succeed(origins)
        : Effect.fail(
            new Config.ConfigError(
              new Schema.SchemaError(
                new SchemaIssue.InvalidValue({
                  message:
                    "T3CODE_CDP_TAB_ORIGINS requires * or comma-separated exact HTTP(S) origins.",
                }),
              ),
            ),
          );
    }),
  ),
  remoteBrowserEndpoint: Config.Redacted("T3CODE_CDP_WS_ENDPOINT").pipe(
    Config.mapEffect((endpoint) => {
      const url = URL.parse(Redacted.value(endpoint));
      return url && ["http:", "https:", "ws:", "wss:"].includes(url.protocol)
        ? Effect.succeed(endpoint)
        : Effect.fail(
            new Config.ConfigError(
              new Schema.SchemaError(
                new SchemaIssue.InvalidValue({
                  message: "T3CODE_CDP_WS_ENDPOINT requires an HTTP or WebSocket URL.",
                }),
              ),
            ),
          );
    }),
    Config.option,
    Config.map(Option.getOrUndefined),
  ),
};

interface RemoteBrowserEnv {
  readonly browserMode: "auto" | "remote-only";
  readonly remoteBrowserEndpoint: Redacted.Redacted<string> | undefined;
  readonly remoteBrowserDevHost: string | undefined;
  readonly remoteBrowserTabOrigins: ReadonlyArray<string>;
}

export function validate(env: RemoteBrowserEnv) {
  return env.browserMode === "remote-only" && !env.remoteBrowserEndpoint
    ? Effect.fail(
        new Config.ConfigError(
          new Schema.SchemaError(
            new SchemaIssue.InvalidValue({
              message: "T3CODE_BROWSER_MODE=remote-only requires T3CODE_CDP_WS_ENDPOINT.",
            }),
          ),
        ),
      )
    : Effect.void;
}

export function toServerConfig(env: RemoteBrowserEnv) {
  return (
    env.remoteBrowserEndpoint && {
      remoteBrowserOnly: env.browserMode === "remote-only",
      remoteBrowserEndpoint: env.remoteBrowserEndpoint,
      remoteBrowserDevHost: env.remoteBrowserDevHost,
      remoteBrowserTabOrigins: env.remoteBrowserTabOrigins,
    }
  );
}
