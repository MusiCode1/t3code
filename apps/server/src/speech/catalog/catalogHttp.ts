import { AuthOrchestrationOperateScope, AuthSettingsWriteScope } from "@t3tools/contracts/auth";
import {
  CloudTtsCatalog as CatalogSchema,
  CloudTtsCatalogConfiguration,
  CloudTtsCatalogConfigurationUpdate,
  CloudTtsCatalogSynthesisRequest,
} from "@t3tools/contracts/cloudTtsCatalog";
import { EnvironmentHttpApi } from "@t3tools/contracts/environmentHttp";
import * as Effect from "effect/Effect";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder";
import {
  annotateEnvironmentRequest,
  failEnvironmentInternal,
  requireEnvironmentScope,
} from "../../auth/http.ts";
import { withCloudTtsDeadline } from "../CloudTts.ts";
import { cloudTtsRateLimitResponse, readTtsJson } from "../cloudTtsHttpCodec.ts";
import { CloudTtsCatalog } from "./CloudTtsCatalog.ts";

const noStore = { "cache-control": "no-store" };

export const catalogHttpApiLayer = HttpApiBuilder.group(
  EnvironmentHttpApi,
  "cloudTtsCatalog",
  (handlers) =>
    Effect.gen(function* () {
      const catalog = yield* CloudTtsCatalog;
      return handlers
        .handleRaw(
          "list",
          Effect.fnUntraced(
            function* ({ endpoint, query }) {
              yield* annotateEnvironmentRequest(endpoint.name);
              yield* requireEnvironmentScope(AuthOrchestrationOperateScope);
              const result = yield* catalog.list(query);
              return yield* HttpServerResponse.schemaJson(CatalogSchema)(result, {
                headers: noStore,
              }).pipe(Effect.orDie);
            },
            Effect.catchTags({ CloudTtsRateLimitError: cloudTtsRateLimitResponse }),
          ),
        )
        .handleRaw(
          "updateConfiguration",
          Effect.fnUntraced(function* ({ endpoint, request }) {
            yield* annotateEnvironmentRequest(endpoint.name);
            yield* requireEnvironmentScope(AuthSettingsWriteScope);
            const update = yield* withCloudTtsDeadline(
              readTtsJson(request, CloudTtsCatalogConfigurationUpdate, 32 * 1024),
            );
            const result = yield* catalog
              .updateConfiguration(update)
              .pipe(Effect.catch(() => failEnvironmentInternal("internal_error")));
            return yield* HttpServerResponse.schemaJson(CloudTtsCatalogConfiguration)(result, {
              headers: noStore,
            }).pipe(Effect.orDie);
          }),
        )
        .handleRaw(
          "synthesize",
          Effect.fnUntraced(
            function* ({ endpoint, request }) {
              yield* annotateEnvironmentRequest(endpoint.name);
              yield* requireEnvironmentScope(AuthOrchestrationOperateScope);
              const input = yield* readTtsJson(
                request,
                CloudTtsCatalogSynthesisRequest,
                128 * 1024,
              );
              const result = yield* catalog.synthesize(input);
              return result.kind === "mp3"
                ? HttpServerResponse.stream(result.audio, {
                    contentType: "audio/mpeg",
                    headers: {
                      "cache-control": "no-store, no-transform",
                      "x-accel-buffering": "no",
                    },
                  })
                : HttpServerResponse.uint8Array(result.audio, {
                    contentType: "audio/wav",
                    headers: noStore,
                  });
            },
            withCloudTtsDeadline,
            Effect.catchTags({ CloudTtsRateLimitError: cloudTtsRateLimitResponse }),
          ),
        );
    }),
);
