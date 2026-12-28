import * as Schema from "effect/Schema";
import * as HttpApiEndpoint from "effect/http-api/HttpApiEndpoint";
import * as HttpApiGroup from "effect/http-api/HttpApiGroup";
import * as HttpApiSchema from "effect/http-api/HttpApiSchema";

import type { CloudTtsHttpDependencies } from "./environmentHttp.ts";
import {
  CloudTtsBodyTooLargeError,
  CloudTtsConfiguration,
  CloudTtsConfigurationUpdate,
  CloudTtsError,
  CloudTtsInputError,
  CloudTtsRateLimitError,
  CloudTtsSynthesisRequest,
  CloudTtsStreamRequest,
  CloudTtsTimeoutError,
  CloudTtsUnavailableError,
} from "./cloudTts.ts";
// fork(cloud-tts-catalog)
import {
  CloudTtsCatalog,
  CloudTtsCatalogConfiguration,
  CloudTtsCatalogConfigurationUpdate,
  CloudTtsCatalogQuery,
  CloudTtsCatalogSynthesisRequest,
} from "./cloudTtsCatalog.ts";

export function makeGroups({ headers, errors, auth }: CloudTtsHttpDependencies) {
  const tts = HttpApiGroup.make("cloudTts").add(
    HttpApiEndpoint.get("configuration", "/api/voice/cloud/tts/configuration", {
      headers: headers,
      success: CloudTtsConfiguration,
      error: errors,
    }).middleware(auth),
    HttpApiEndpoint.post("updateConfiguration", "/api/voice/cloud/tts/configuration", {
      headers: headers,
      payload: CloudTtsConfigurationUpdate,
      success: CloudTtsConfiguration,
      error: [...errors, CloudTtsInputError, CloudTtsBodyTooLargeError],
    }).middleware(auth),
    HttpApiEndpoint.post("synthesize", "/api/voice/cloud/tts/synthesize", {
      headers: headers,
      payload: CloudTtsSynthesisRequest,
      success: Schema.Uint8Array.pipe(HttpApiSchema.asUint8Array({ contentType: "audio/mpeg" })),
      error: [
        ...errors,
        CloudTtsInputError,
        CloudTtsBodyTooLargeError,
        CloudTtsError,
        CloudTtsRateLimitError,
        CloudTtsUnavailableError,
        CloudTtsTimeoutError,
      ],
    }).middleware(auth),
    // fork(read-aloud-latency) checked-stream-route
    HttpApiEndpoint.post("streamSynthesis", "/api/voice/cloud/tts/synthesize/stream", {
      headers: headers,
      payload: CloudTtsStreamRequest,
      success: Schema.Uint8Array.pipe(HttpApiSchema.asUint8Array({ contentType: "audio/mpeg" })),
      error: [
        ...errors,
        CloudTtsInputError,
        CloudTtsBodyTooLargeError,
        CloudTtsError,
        CloudTtsRateLimitError,
        CloudTtsUnavailableError,
        CloudTtsTimeoutError,
      ],
    }).middleware(auth),
  );

  // fork(cloud-tts-catalog)
  const catalog = HttpApiGroup.make("cloudTtsCatalog").add(
    HttpApiEndpoint.get("list", "/api/voice/cloud/tts/catalog", {
      headers: headers,
      query: CloudTtsCatalogQuery,
      success: CloudTtsCatalog,
      error: [
        ...errors,
        CloudTtsInputError,
        CloudTtsError,
        CloudTtsRateLimitError,
        CloudTtsUnavailableError,
        CloudTtsTimeoutError,
      ],
    }).middleware(auth),
    HttpApiEndpoint.post("updateConfiguration", "/api/voice/cloud/tts/catalog/configuration", {
      headers: headers,
      payload: CloudTtsCatalogConfigurationUpdate,
      success: CloudTtsCatalogConfiguration,
      error: [...errors, CloudTtsInputError, CloudTtsBodyTooLargeError, CloudTtsTimeoutError],
    }).middleware(auth),
    HttpApiEndpoint.post("synthesize", "/api/voice/cloud/tts/catalog/synthesize", {
      headers: headers,
      payload: CloudTtsCatalogSynthesisRequest,
      success: [
        Schema.Uint8Array.pipe(HttpApiSchema.asUint8Array({ contentType: "audio/mpeg" })),
        Schema.Uint8Array.pipe(HttpApiSchema.asUint8Array({ contentType: "audio/wav" })),
      ],
      error: [
        ...errors,
        CloudTtsInputError,
        CloudTtsBodyTooLargeError,
        CloudTtsError,
        CloudTtsRateLimitError,
        CloudTtsUnavailableError,
        CloudTtsTimeoutError,
      ],
    }).middleware(auth),
  );

  return { tts, catalog };
}
