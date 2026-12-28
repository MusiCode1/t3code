import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as Headers from "effect/http/Headers";
import * as HttpMiddleware from "effect/http/HttpMiddleware";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";

import { isOwnOrigin, parseWebOrigins } from "../core/webOrigins.ts";

const WEB_ORIGINS_ENV = "T3CODE_GATEWAY_WEB_ORIGINS";

/** Web clients on other origins that may sign in to this server through its gateway. */
export const webOriginsFromConfig = Effect.gen(function* () {
  const value = yield* Config.String(WEB_ORIGINS_ENV).pipe(Config.withDefault(""));
  const { origins, invalid } = parseWebOrigins(value);
  if (invalid.length > 0) {
    yield* Effect.logWarning(
      `Ignored ${WEB_ORIGINS_ENV} entries that are not exact HTTPS origins.`,
      { entries: invalid },
    );
  }
  return origins;
});

const varyOrigin = (response: HttpServerResponse.HttpServerResponse) => {
  const vary = response.headers.vary;
  return vary
    ?.toLowerCase()
    .split(/\s*,\s*/)
    .includes("origin")
    ? response
    : HttpServerResponse.setHeader(response, "vary", vary ? `${vary}, Origin` : "Origin");
};

/**
 * Credentialed CORS for the configured web origins, or undefined when there are none. The gateway
 * reads its own cookie from these requests. This server drops cookies, so its browser session
 * cannot stand in for the client's bearer credential.
 */
export const makeWebCors = Effect.fn("GatewayWebOrigins.makeWebCors")(function* (options: {
  readonly allowedMethods: ReadonlyArray<string>;
  readonly allowedHeaders: ReadonlyArray<string>;
  readonly exposedHeaders: ReadonlyArray<string>;
  readonly maxAge: number;
}) {
  const origins = yield* webOriginsFromConfig;
  if (origins.size === 0) return undefined;
  const cors = HttpMiddleware.cors({
    ...options,
    allowedOrigins: (origin) => origins.has(origin),
    credentials: true,
  });
  return Effect.fnUntraced(function* <E, R>(
    httpEffect: Effect.Effect<HttpServerResponse.HttpServerResponse, E, R>,
    otherwise: Effect.Effect<
      HttpServerResponse.HttpServerResponse,
      E,
      R | HttpServerRequest.HttpServerRequest
    >,
  ) {
    const request = yield* HttpServerRequest.HttpServerRequest;
    const origin = request.headers.origin;
    // A cached answer to one origin must not satisfy a credentialed request from another.
    if (origin === undefined || !origins.has(origin) || isOwnOrigin(origin, request.headers))
      return varyOrigin(yield* otherwise);
    return yield* cors(
      Effect.provideService(
        httpEffect,
        HttpServerRequest.HttpServerRequest,
        request.modify({ headers: Headers.remove(request.headers, "cookie") }),
      ),
    );
  });
});
