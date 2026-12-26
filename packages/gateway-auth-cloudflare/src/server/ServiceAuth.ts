import { bindGatewayFetch } from "@t3tools/gateway-auth-core/server/outbound";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

const decodeFiles = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Record(Schema.String, Schema.String)),
);
const headerValue = Schema.String.check(Schema.isPattern(/^[!-~]{1,2048}$/));
const decodeCredentials = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Struct({ client_id: headerValue, client_secret: headerValue })),
);

export const serviceAuthFromConfig = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const configured = yield* Config.string("T3CODE_CLOUDFLARE_ACCESS_PEER_CREDENTIAL_FILES").pipe(
    Config.withDefault("{}"),
    Effect.orElseSucceed(() => "{}"),
  );
  const files = new Map(
    Object.entries(Option.getOrElse(decodeFiles(configured), () => ({}))).filter(
      ([origin, file]) =>
        URL.parse(origin)?.protocol === "https:" &&
        URL.parse(origin)?.origin === origin &&
        path.isAbsolute(file),
    ),
  );

  return Effect.fn("CloudflareAccess.serviceAuth")(function* (
    origin: string,
    fetch: typeof globalThis.fetch,
  ) {
    const file = files.get(origin);
    if (file === undefined) return undefined;
    // Read again on each link operation so an administrator can rotate the file in place.
    const decoded = yield* fs
      .readFileString(file)
      .pipe(Effect.map(decodeCredentials), Effect.orElseSucceed(Option.none));
    if (Option.isNone(decoded)) return undefined;
    return bindGatewayFetch(fetch, origin, {
      "CF-Access-Client-Id": decoded.value.client_id,
      "CF-Access-Client-Secret": decoded.value.client_secret,
    });
  });
});
