// oxlint-disable effecttsgo/node-builtin-import -- the callback page allows its one script by hash.
import * as NodeCrypto from "node:crypto";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";

import {
  handoffPath,
  webCallbackPath,
  webCallbackUrl,
  webHandoffChannel,
  webOriginParam,
} from "../core/handoffProtocol.ts";
import * as ExternalIdentityHandoff from "./ExternalIdentityHandoff.ts";
import { webOriginsFromConfig } from "./webOrigins.ts";

export interface RouteOptions<PairError> {
  readonly requestUrl: (request: HttpServerRequest.HttpServerRequest) => Option.Option<URL>;
  readonly issuePairingCredential: ExternalIdentityHandoff.IssuePairingCredential<PairError>;
  readonly callback: string;
  readonly legacy: { readonly path: `/${string}`; readonly providerId: string };
}

const headers = {
  "cache-control": "no-store",
  // `no-referrer` sends `Origin: null` on the form POST, which the origin check rejects.
  "referrer-policy": "same-origin",
  "content-security-policy":
    "default-src 'none'; form-action 'self' t3code:; frame-ancestors 'none'",
  "x-content-type-options": "nosniff",
};

// The sign-in form redirects to the web client, which `form-action` also governs.
const confirmHeaders = (webOrigin: string | undefined) =>
  webOrigin === undefined
    ? headers
    : {
        ...headers,
        "content-security-policy": `default-src 'none'; form-action 'self' ${webOrigin}; frame-ancestors 'none'`,
      };

const callbackScript = `new BroadcastChannel(${JSON.stringify(webHandoffChannel)}).postMessage(location.hash.slice(1));history.replaceState(null,"",location.pathname);close();`;
const callbackPage = HttpServerResponse.text(
  `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>T3 Code sign-in</title><p>You can close this window.</p><script>${callbackScript}</script></html>`,
  {
    headers: {
      ...headers,
      "content-security-policy": `default-src 'none'; script-src 'sha256-${NodeCrypto.createHash("sha256").update(callbackScript).digest("base64")}'; frame-ancestors 'none'`,
    },
    contentType: "text/html; charset=utf-8",
  },
);

const status = {
  disabled: 404,
  unauthenticated: 401,
  invalid: 400,
  forbidden: 403,
  replayed: 409,
  busy: 429,
} as const;

function escapeHtml(text: string) {
  return text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}

function register<PairError>(
  options: RouteOptions<PairError>,
  formPath: `/${string}`,
  providerId?: string,
) {
  return HttpRouter.use(
    Effect.fnUntraced(function* (router) {
      const service = yield* ExternalIdentityHandoff.ExternalIdentityHandoff;
      const handle = Effect.gen(function* () {
        const request = yield* HttpServerRequest.HttpServerRequest;
        const url = Option.getOrUndefined(options.requestUrl(request));
        const result = yield* service.handoff({
          request,
          ...(providerId === undefined ? {} : { providerId }),
          data: !url
            ? { kind: "invalid" }
            : request.method === "GET"
              ? {
                  kind: "begin",
                  pub: url.searchParams.get("pub") ?? "",
                  state: url.searchParams.get("state") ?? "",
                  ...(url.searchParams.has(webOriginParam)
                    ? { webOrigin: url.searchParams.get(webOriginParam) ?? "" }
                    : {}),
                }
              : {
                  kind: "complete",
                  sameOriginForm:
                    request.headers.origin === url.origin &&
                    request.headers["content-type"]?.split(";")[0] ===
                      "application/x-www-form-urlencoded" &&
                    /^\d{1,3}$/.test(request.headers["content-length"] ?? ""),
                  readForm: request.text.pipe(
                    Effect.map((body) => (body.length > 999 ? null : new URLSearchParams(body))),
                    Effect.orElseSucceed(() => null),
                  ),
                },
        });
        switch (result.kind) {
          case "confirm":
            return HttpServerResponse.text(
              `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>T3 Code sign-in</title><h1>T3 Code sign-in</h1><p>T3 Code${result.webOrigin === undefined ? "" : ` at ${escapeHtml(result.webOrigin)}`} requests access as <!--email_off-->${escapeHtml(result.email)}<!--/email_off-->.</p><p>Approve only if this code matches the one shown in the app.</p><p><strong>${result.code}</strong></p><form method="post" action="${formPath}"><input type="hidden" name="csrf" value="${result.csrf}"><button name="decision" value="approve">Approve</button> <button name="decision" value="deny">Deny</button></form></html>`,
              {
                headers: confirmHeaders(result.webOrigin),
                contentType: "text/html; charset=utf-8",
              },
            );
          case "denied":
            if (result.webOrigin !== undefined)
              return HttpServerResponse.redirect(
                webCallbackUrl(result.webOrigin, result.state, result),
                { status: 303, headers },
              );
            return HttpServerResponse.text("Sign-in denied.", { headers });
          case "delivered":
            return HttpServerResponse.redirect(
              result.webOrigin === undefined
                ? `${options.callback}?${new URLSearchParams({ payload: result.payload, state: result.state })}`
                : webCallbackUrl(result.webOrigin, result.state, result),
              { status: 303, headers },
            );
        }
      }).pipe(
        Effect.catchTags({
          HandoffRejected: (error) =>
            Effect.succeed(HttpServerResponse.empty({ status: status[error.reason], headers })),
          HandoffDeliveryFailed: () =>
            Effect.succeed(HttpServerResponse.empty({ status: 500, headers })),
        }),
      );
      yield* router.add("GET", formPath, handle);
      yield* router.add("POST", formPath, handle);
    }),
  );
}

export const layer = <PairError>(options: RouteOptions<PairError>) =>
  Layer.unwrap(
    Effect.map(webOriginsFromConfig, (webOrigins) =>
      Layer.mergeAll(
        register(options, handoffPath),
        register(options, options.legacy.path, options.legacy.providerId),
        HttpRouter.add("GET", webCallbackPath, callbackPage),
      ).pipe(
        Layer.provide(ExternalIdentityHandoff.layer(options.issuePairingCredential, webOrigins)),
      ),
    ),
  );
