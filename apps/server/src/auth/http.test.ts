// oxlint-disable-next-line effecttsgo/node-builtin-import -- Tests decrypt the native ECDH handoff.
import * as NodeCrypto from "node:crypto";
// fork(gateway-auth): verify the application's real session and handoff integration.
import * as CloudflareAccess from "@t3tools/gateway-auth-cloudflare/server/driver";
import * as ExternalIdentity from "@t3tools/gateway-auth-core/server/identity";
import * as Handoff from "@t3tools/gateway-auth-core/server/handoff";
import {
  handoffRoutes as makeHandoffRoutes,
  layerGatewayPairingPolicy,
} from "@t3tools/gateway-auth-definitions/server/registry";
import { requestUrl } from "../requestUrl.ts";
import * as NodePlatformCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer";
import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  AuthTokenExchangeGrantType,
  AuthAccessTokenResult,
  AuthEnvironmentBootstrapTokenType,
  AuthAccessTokenType,
} from "@t3tools/contracts/auth";
import { EnvironmentHttpApi } from "@t3tools/contracts/environmentHttp";
import { expect, it } from "@effect/vitest";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import * as TestClock from "effect/testing/TestClock";
import * as Etag from "effect/http/Etag";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpPlatform from "effect/http/HttpPlatform";
import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder";
import * as HttpApi from "effect/http-api/HttpApi";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpClientResponse from "effect/http/HttpClientResponse";

import * as ServerConfig from "../config.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as EnvironmentAuth from "./EnvironmentAuth.ts";
import { makeDpopKey } from "./dpop.testkit.ts";
import * as ServerSecretStore from "./ServerSecretStore.ts";
import * as AuthHttp from "./http.ts";
import * as ManagedPolicy from "../policy/ManagedPolicy.ts";

const DEV_TOKEN = "reusable-dev-auth-token-that-is-long-enough";
class AuthTestApi extends HttpApi.make("environment").add(EnvironmentHttpApi.groups.auth) {}

const layerConfig = Layer.effect(
  ServerConfig.ServerConfig,
  Effect.gen(function* () {
    const config = yield* ServerConfig.ServerConfig;
    return {
      ...config,
      mode: "web",
      devUrl: new URL("http://127.0.0.1:5173"),
      devAuthToken: Redacted.make(DEV_TOKEN),
    } satisfies ServerConfig.ServerConfig["Service"];
  }),
).pipe(Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "t3-auth-http-test-" })));

const layerEnvironmentAuth = EnvironmentAuth.layer.pipe(
  Layer.provide(ManagedPolicy.layerTest()),
  Layer.provide(SqlitePersistence.layerMemory),
  Layer.provide(ServerSecretStore.layer),
  Layer.provide(ServerEnvironment.layerIdentity),
  Layer.provide(layerConfig),
);
const makeAuthRoutes = (providers: ReadonlyArray<ExternalIdentity.Provider>) =>
  HttpApiBuilder.layer(AuthTestApi).pipe(
    Layer.provide(
      AuthHttp.layer.pipe(
        Layer.provide(Layer.succeed(ExternalIdentity.ExternalIdentity, providers)),
      ),
    ),
    Layer.provide(AuthHttp.layerAuthenticatedAuth),
    Layer.provideMerge(layerEnvironmentAuth),
    Layer.provide(layerConfig),
    Layer.provideMerge(
      HttpPlatform.layer.pipe(
        Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodePlatformCrypto.layer)),
        Layer.provideMerge(Etag.layerWeak),
      ),
    ),
    Layer.provide(Layer.mergeAll(NodeServices.layer, NodePlatformCrypto.layer)),
  );

const layerRoutes = makeAuthRoutes([]);

const encodeJson = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));
const decodeAccessToken = Schema.decodeUnknownSync(AuthAccessTokenResult);
const postJson = (path: string, body: unknown, headers?: Readonly<Record<string, string>>) =>
  new Request(`http://127.0.0.1${path}`, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: encodeJson(body),
  });

it.effect("opens a browser session with the first provider that verifies the request", () =>
  Effect.gen(function* () {
    const random = yield* SecureRandom.SecureRandom;
    const secretStore = yield* ServerSecretStore.ServerSecretStore;
    const requestContext = Context.make(SecureRandom.SecureRandom, random).pipe(
      Context.add(ServerSecretStore.ServerSecretStore, secretStore),
    );
    const provider: ExternalIdentity.Provider = {
      id: "test-gateway",
      label: "Test Gateway",
      verifyRequest: () => Effect.succeedSome({ subject: "owner", email: "owner@example.com" }),
    };
    const decline = { ...provider, id: "declines", verifyRequest: () => Effect.succeedNone };
    return yield* Effect.acquireUseRelease(
      Effect.sync(
        () =>
          [
            HttpRouter.toWebHandler(layerRoutes, { disableLogger: true }),
            HttpRouter.toWebHandler(makeAuthRoutes([decline, provider]), { disableLogger: true }),
          ] as const,
      ),
      ([withoutProvider, withProvider]) =>
        Effect.promise(async () => {
          const sessionRequest = () => new Request("https://t3.example.com/api/auth/session");
          const anonymous = await withoutProvider.handler(sessionRequest(), requestContext);
          expect(await anonymous.json()).toMatchObject({ authenticated: false });
          expect(anonymous.headers.getSetCookie()).toEqual([]);
          const accepted = await withProvider.handler(sessionRequest(), requestContext);
          expect(await accepted.json()).toMatchObject({
            authenticated: true,
            sessionMethod: "browser-session-cookie",
          });
          expect(accepted.headers.getSetCookie()).toContainEqual(
            expect.stringMatching(/^t3_session_[^=]+=.+HttpOnly/i),
          );
          const cookies = accepted.headers.getSetCookie();
          expect(cookies).toHaveLength(1);
          const repeat = sessionRequest();
          repeat.headers.set("cookie", cookies[0]!.split(";")[0]!);
          const resumed = await withProvider.handler(repeat, requestContext);
          expect(await resumed.json()).toMatchObject({ authenticated: true });
          expect(resumed.headers.getSetCookie()).toEqual([]);
        }),
      (handlers) =>
        Effect.forEach(handlers, ({ dispose }) => Effect.promise(() => dispose()), {
          concurrency: 2,
          discard: true,
        }),
    );
  }).pipe(
    Effect.provide(
      ServerSecretStore.layer.pipe(
        Layer.provide(layerConfig),
        Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodePlatformCrypto.layer)),
      ),
    ),
  ),
);

it.effect("sets the selected browser session cookies through the HTTP route", () =>
  Effect.gen(function* () {
    const random = yield* SecureRandom.SecureRandom;
    const secretStore = yield* ServerSecretStore.ServerSecretStore;
    const requestContext = Context.make(SecureRandom.SecureRandom, random).pipe(
      Context.add(ServerSecretStore.ServerSecretStore, secretStore),
    );
    return yield* Effect.acquireUseRelease(
      Effect.sync(
        () =>
          [
            HttpRouter.toWebHandler(layerRoutes, { disableLogger: true }),
            HttpRouter.toWebHandler(layerRoutes, { disableLogger: true }),
          ] as const,
      ),
      ([environmentA, environmentB]) =>
        Effect.promise(async () => {
          const devResponse = await environmentA.handler(
            postJson("/api/auth/browser-session", { credential: DEV_TOKEN }),
            requestContext,
          );
          expect(devResponse.status).toBe(200);
          const retiredScopeResponse = await environmentA.handler(
            new Request("http://127.0.0.1/oauth/token", {
              method: "POST",
              body: new URLSearchParams({
                grant_type: AuthTokenExchangeGrantType,
                subject_token: DEV_TOKEN,
                subject_token_type: AuthEnvironmentBootstrapTokenType,
                requested_token_type: AuthAccessTokenType,
                scope: "review:write",
              }),
            }),
            requestContext,
          );
          expect(retiredScopeResponse.status).toBe(400);
          expect(await retiredScopeResponse.json()).toMatchObject({ reason: "invalid_scope" });

          const devCookies = devResponse.headers.getSetCookie();
          const devCookie = devCookies.find((cookie) => cookie.startsWith("t3_dev_session_"));
          expect(devCookie).toContain("HttpOnly");
          expect(devCookie).toContain(`=${DEV_TOKEN};`);
          expect(devCookies).toContainEqual(
            expect.stringMatching(/^t3_session_[^=]*=;.*Max-Age=0/),
          );
          expect(devCookies.filter((cookie) => /;\s*Secure/i.test(cookie))).toEqual([]);
          const httpsResponse = await environmentA.handler(
            postJson(
              "/api/auth/browser-session",
              { credential: DEV_TOKEN },
              { "x-forwarded-proto": "https" },
            ),
            requestContext,
          );
          const httpsCookies = httpsResponse.headers.getSetCookie();
          expect(httpsCookies).toHaveLength(2);
          for (const cookie of httpsCookies) expect(cookie).toMatch(/;\s*Secure/i);
          const devCookieHeader = devCookie?.split(";", 1)[0] ?? "";
          const environmentBSession = await environmentB.handler(
            new Request("http://127.0.0.1/api/auth/session", {
              headers: { cookie: devCookieHeader },
            }),
            requestContext,
          );
          expect(environmentBSession.status).toBe(200);
          expect(await environmentBSession.json()).toMatchObject({ authenticated: true });

          const pairingResponse = await environmentA.handler(
            postJson(
              "/api/auth/pairing-token",
              { scopes: ["orchestration:read"] },
              { cookie: devCookieHeader },
            ),
            requestContext,
          );
          expect(pairingResponse.status).toBe(200);
          // Only a session with a proof key can bind a code to it.
          const unboundKeyResponse = await environmentA.handler(
            postJson(
              "/api/auth/pairing-token",
              { bindToSessionKey: true },
              { cookie: devCookieHeader },
            ),
            requestContext,
          );
          expect(unboundKeyResponse.status).toBe(400);
          expect(await unboundKeyResponse.json()).toMatchObject({ reason: "session_key_required" });
          const pairing = (await pairingResponse.json()) as { credential: string };
          const restrictedResponse = await environmentA.handler(
            postJson("/api/auth/browser-session", { credential: pairing.credential }),
            requestContext,
          );
          expect(restrictedResponse.status).toBe(200);
          const restrictedCookies = restrictedResponse.headers.getSetCookie();
          expect(restrictedCookies).toHaveLength(1);
          expect(restrictedCookies[0]).toMatch(/^t3_session_/);
          expect(restrictedCookies[0]).not.toContain("t3_dev_session_");
        }),
      ([environmentA, environmentB]) =>
        Effect.promise(() => Promise.all([environmentA.dispose(), environmentB.dispose()])),
    );
  }).pipe(
    Effect.provide(
      ServerSecretStore.layer.pipe(
        Layer.provide(layerConfig),
        Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodePlatformCrypto.layer)),
      ),
    ),
  ),
);

it.effect.each(["DPoP", "dpop"])("challenges a refused %s request with DPoP", (scheme) =>
  Effect.gen(function* () {
    const random = yield* SecureRandom.SecureRandom;
    const secretStore = yield* ServerSecretStore.ServerSecretStore;
    const requestContext = Context.make(SecureRandom.SecureRandom, random).pipe(
      Context.add(ServerSecretStore.ServerSecretStore, secretStore),
    );
    return yield* Effect.acquireUseRelease(
      Effect.sync(() => HttpRouter.toWebHandler(layerRoutes, { disableLogger: true })),
      (environment) =>
        Effect.promise(async () => {
          const refused = await environment.handler(
            postJson(
              "/api/auth/pairing-token",
              { scopes: ["orchestration:read"] },
              { authorization: `${scheme} not-a-valid-token` },
            ),
            requestContext,
          );
          expect(refused.status).toBe(401);
          expect(refused.headers.get("www-authenticate")).toBe("DPoP");
        }),
      (environment) => Effect.promise(() => environment.dispose()),
    );
  }).pipe(
    Effect.provide(
      ServerSecretStore.layer.pipe(
        Layer.provide(layerConfig),
        Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodePlatformCrypto.layer)),
      ),
    ),
  ),
);

// The web handler runs on its own runtime, so proofs need wall-clock time.
it.live("checks token-endpoint DPoP proofs without writing replay state", () =>
  Effect.gen(function* () {
    const random = yield* SecureRandom.SecureRandom;
    const baseSecretStore = yield* ServerSecretStore.ServerSecretStore;
    const written: Array<string> = [];
    const recordingSecretStore = ServerSecretStore.ServerSecretStore.of({
      ...baseSecretStore,
      create: (name, value) =>
        Effect.sync(() => void written.push(name)).pipe(
          Effect.andThen(baseSecretStore.create(name, value)),
        ),
    });
    const requestContext = Context.make(SecureRandom.SecureRandom, random).pipe(
      Context.add(ServerSecretStore.ServerSecretStore, recordingSecretStore),
    );
    const url = "http://127.0.0.1/oauth/token";
    const key = makeDpopKey();
    const iat = Math.floor((yield* DateTime.now).epochMilliseconds / 1_000);
    const tokenRequest = (subjectToken: string, proof: string) =>
      new Request(url, {
        method: "POST",
        headers: { host: "127.0.0.1", dpop: proof },
        body: new URLSearchParams({
          grant_type: AuthTokenExchangeGrantType,
          subject_token: subjectToken,
          subject_token_type: AuthEnvironmentBootstrapTokenType,
          requested_token_type: AuthAccessTokenType,
        }),
      });
    return yield* Effect.acquireUseRelease(
      Effect.sync(() => HttpRouter.toWebHandler(layerRoutes, { disableLogger: true })),
      (environment) =>
        Effect.promise(async () => {
          const unknownToken = await environment.handler(
            tokenRequest("not-a-pairing-token", key.sign({ method: "POST", url, token: "", iat })),
            requestContext,
          );
          expect(unknownToken.status).toBe(401);
          expect(await unknownToken.json()).not.toHaveProperty("dpopFailureReason");

          const accepted = await environment.handler(
            tokenRequest(DEV_TOKEN, key.sign({ method: "POST", url, token: "", iat })),
            requestContext,
          );
          expect(accepted.status).toBe(200);
          expect(await accepted.json()).toMatchObject({ token_type: "DPoP" });

          const badProof = await environment.handler(
            tokenRequest(DEV_TOKEN, "not-a-proof"),
            requestContext,
          );
          expect(badProof.status).toBe(401);
          expect(badProof.headers.get("www-authenticate")).toBe("DPoP");
          expect(written).toEqual([]);
        }),
      (environment) => Effect.promise(() => environment.dispose()),
    );
  }).pipe(
    Effect.provide(
      ServerSecretStore.layer.pipe(
        Layer.provide(layerConfig),
        Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodePlatformCrypto.layer)),
      ),
    ),
  ),
);

it.live("requires approval and delivers a one-time credential only to the requesting key", () =>
  Effect.gen(function* () {
    const random = yield* SecureRandom.SecureRandom;
    const secretStore = yield* ServerSecretStore.ServerSecretStore;
    const requestContext = Context.make(SecureRandom.SecureRandom, random).pipe(
      Context.add(ServerSecretStore.ServerSecretStore, secretStore),
    );
    const keys = NodeCrypto.generateKeyPairSync("ec", { namedCurve: "prime256v1" });
    const pub = keys.publicKey.export({ format: "der", type: "spki" }).toString("base64url");
    const state = NodeCrypto.randomBytes(32).toString("base64url");
    const origin = "https://t3.example.com";
    const path = "/api/auth/external/handoff";
    const alias = "/api/auth/cloudflare-access/handoff";
    const issuer = "https://example.cloudflareaccess.com";
    const audience = "synthetic-access-audience";
    const now = Math.floor((yield* DateTime.now).epochMilliseconds / 1000);
    const signingKey = NodeCrypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
    const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
    const unsigned = `${encode({ alg: "RS256", kid: "test-key" })}.${encode({
      iss: issuer,
      aud: [audience],
      email: "owner@example.com",
      exp: now + 300,
      iat: now,
      type: "app",
    })}`;
    const assertion = `${unsigned}.${NodeCrypto.sign("sha256", Buffer.from(unsigned), signingKey.privateKey).toString("base64url")}`;
    const accessHeaders = { [CloudflareAccess.CLOUDFLARE_ACCESS_ASSERTION_HEADER]: assertion };
    const certs = HttpClient.make((request) =>
      Effect.succeed(
        HttpClientResponse.fromWeb(
          request,
          Response.json({
            keys: [
              { ...signingKey.publicKey.export({ format: "jwk" }), alg: "RS256", kid: "test-key" },
            ],
          }),
        ),
      ),
    );
    const handoffRoutes = Layer.unwrap(
      Effect.gen(function* () {
        const auth = yield* EnvironmentAuth.EnvironmentAuth;
        return makeHandoffRoutes({ requestUrl, issuePairingCredential: auth.createPairingLink });
      }),
    ).pipe(
      Layer.provide(
        ExternalIdentity.layer([
          CloudflareAccess.make({
            teamDomain: "example.cloudflareaccess.com",
            audiences: [audience],
          }).pipe(Effect.asSome),
        ]).pipe(
          Layer.provideMerge(
            Layer.mergeAll(Layer.succeed(HttpClient.HttpClient, certs), NodePlatformCrypto.layer),
          ),
        ),
      ),
      Layer.provide(layerEnvironmentAuth),
      Layer.provide(layerConfig),
      Layer.provide(NodeServices.layer),
      Layer.provide(NodePlatformCrypto.layer),
    );
    return yield* Effect.acquireUseRelease(
      Effect.sync(() =>
        HttpRouter.toWebHandler(
          Layer.merge(layerRoutes, handoffRoutes).pipe(
            Layer.provide(layerGatewayPairingPolicy),
            Layer.provide(
              ConfigProvider.layer(
                ConfigProvider.fromUnknown({
                  T3CODE_CLOUDFLARE_ACCESS_TEAM_DOMAIN: "example.cloudflareaccess.com",
                  T3CODE_CLOUDFLARE_ACCESS_AUD: audience,
                  T3CODE_GATEWAY_WEB_ORIGINS: "https://web.example.com",
                }),
              ),
            ),
          ),
          { disableLogger: true },
        ),
      ),
      ({ handler }) =>
        Effect.promise(async () => {
          const get = (
            query: Record<string, string>,
            headers: Record<string, string> = accessHeaders,
            endpoint = path,
          ) =>
            handler(
              new Request(`${origin}${endpoint}?${new URLSearchParams(query)}`, { headers }),
              requestContext,
            );
          const post = (csrf: string, from = origin, decision = "approve", endpoint = path) => {
            const body = new URLSearchParams({ csrf, decision }).toString();
            return handler(
              new Request(`${origin}${endpoint}`, {
                method: "POST",
                headers: {
                  ...accessHeaders,
                  origin: from,
                  host: "t3.example.com",
                  "content-type": "application/x-www-form-urlencoded",
                  "content-length": String(body.length),
                },
                body,
              }),
              requestContext,
            );
          };
          expect((await get({ pub, state }, {})).status).toBe(401);
          expect((await get({ pub: "malformed", state })).status).toBe(400);
          expect((await get({ pub })).status).toBe(400);
          const page = await get({ pub, state });
          expect(page.status).toBe(200);
          expect(page.headers.get("location")).toBeNull();
          expect(page.headers.get("referrer-policy")).toBe("same-origin");
          const html = await page.text();
          expect(html).toContain(Handoff.handoffCode(pub, state));
          expect(html).toContain("<!--email_off-->owner@example.com<!--/email_off-->");
          expect(html).toContain(`action="${path}"`);
          const legacyPage = await get({ pub, state }, accessHeaders, alias);
          expect(legacyPage.status).toBe(200);
          const legacyHtml = await legacyPage.text();
          expect(legacyHtml).toContain(`action="${alias}"`);
          const legacyCsrf = /name="csrf" value="([^"]+)"/.exec(legacyHtml)?.[1];
          if (!legacyCsrf) throw new Error("Missing legacy confirmation form token");
          expect((await post(legacyCsrf, origin, "deny", alias)).status).toBe(200);
          expect(html).not.toContain(assertion);
          const csrf = /name="csrf" value="([^"]+)"/.exec(html)?.[1];
          if (!csrf) throw new Error("Missing confirmation form token");
          expect((await post("invalid")).status).toBe(403);
          expect((await post(csrf, "https://other.example.com")).status).toBe(403);
          expect((await post(csrf, "null")).status).toBe(403);
          const approved = await post(csrf);
          expect(approved.status).toBe(303);
          const location = approved.headers.get("location");
          if (!location) throw new Error("Missing handoff callback");
          expect(location).not.toContain(assertion);
          const callback = new URL(location);
          expect(callback.searchParams.get("state")).toBe(state);
          function decrypt(
            key: NodeCrypto.KeyObject,
            payload = callback.searchParams.get("payload"),
            withState = state,
          ) {
            const [sender, iv, data] = (payload ?? "").split(".");
            if (!sender || !iv || !data) throw new Error("Incomplete payload");
            const senderKey = NodeCrypto.createPublicKey({
              key: Buffer.from(sender, "base64url"),
              format: "der",
              type: "spki",
            });
            const shared = NodeCrypto.diffieHellman({ privateKey: key, publicKey: senderKey });
            const aesKey = Buffer.from(
              NodeCrypto.hkdfSync("sha256", shared, withState, "t3-access-handoff-v1", 32),
            );
            const decipher = NodeCrypto.createDecipheriv(
              "aes-256-gcm",
              aesKey,
              Buffer.from(iv, "base64url"),
            );
            const bytes = Buffer.from(data, "base64url");
            decipher.setAAD(Buffer.from(withState));
            decipher.setAuthTag(bytes.subarray(-16));
            return JSON.parse(
              Buffer.concat([decipher.update(bytes.subarray(0, -16)), decipher.final()]).toString(),
            );
          }
          expect(() =>
            decrypt(NodeCrypto.generateKeyPairSync("ec", { namedCurve: "prime256v1" }).privateKey),
          ).toThrow();
          const decoded = decrypt(keys.privateKey);
          expect(decoded.accessToken).toBe(assertion);
          expect(typeof decoded.pairingCredential).toBe("string");
          const dpop = makeDpopKey();
          const tokenUrl = `${origin}/oauth/token`;
          const exchange = (
            token: string,
            type: typeof AuthEnvironmentBootstrapTokenType | typeof AuthAccessTokenType,
          ) =>
            handler(
              new Request(tokenUrl, {
                method: "POST",
                headers: {
                  host: "t3.example.com",
                  "x-forwarded-proto": "https",
                  dpop: dpop.sign({ method: "POST", url: tokenUrl, token: "", iat: now }),
                },
                body: new URLSearchParams({
                  grant_type: AuthTokenExchangeGrantType,
                  subject_token_type: type,
                  subject_token: token,
                  requested_token_type: AuthAccessTokenType,
                }),
              }),
              requestContext,
            );
          const paired = await exchange(
            decoded.pairingCredential,
            AuthEnvironmentBootstrapTokenType,
          );
          const pairedPayload = await paired.json();
          expect(paired.status, JSON.stringify(pairedPayload)).toBe(200);
          const { access_token } = decodeAccessToken(pairedPayload);
          const renewed = await exchange(access_token, AuthAccessTokenType);
          expect(renewed.status).toBe(200);
          const renewal = decodeAccessToken(await renewed.json());
          expect(renewal.token_type).toBe("DPoP");
          expect(renewal.expires_in).toBeGreaterThanOrEqual(3590);
          expect(renewal.expires_in).toBeLessThanOrEqual(3600);
          expect(
            (await exchange(decoded.pairingCredential, AuthEnvironmentBootstrapTokenType)).status,
          ).toBe(401);
          expect((await post(csrf)).status).toBe(403);
          expect((await get({ pub, state })).status).toBe(409);
          expect((await get({ pub, state }, accessHeaders, alias)).status).toBe(409);

          const webKeys = NodeCrypto.generateKeyPairSync("ec", { namedCurve: "prime256v1" });
          const webQuery = {
            pub: webKeys.publicKey.export({ format: "der", type: "spki" }).toString("base64url"),
            state,
          };
          const web_origin = "https://web.example.com";
          const refused = { ...webQuery, web_origin: "https://other.example.com" };
          expect((await get(refused)).status).toBe(403);
          const webState = NodeCrypto.randomBytes(32).toString("base64url");
          const webPage = await get({ ...webQuery, state: webState, web_origin });
          expect(webPage.headers.get("content-security-policy")).toContain(
            `form-action 'self' ${web_origin};`,
          );
          const webCsrf = /name="csrf" value="([^"]+)"/.exec(await webPage.text())?.[1];
          if (!webCsrf) throw new Error("Missing web confirmation form token");
          const webCallback = new URL((await post(webCsrf)).headers.get("location") ?? "");
          expect(webCallback.origin).toBe(web_origin);
          expect(webCallback.search).toBe("");
          const fragment = new URLSearchParams(webCallback.hash.slice(1));
          expect(fragment.get("state")).toBe(webState);
          // The gateway's token stays in the browser's HttpOnly cookie.
          expect(
            Object.keys(decrypt(webKeys.privateKey, fragment.get("payload"), webState)),
          ).toEqual(["pairingCredential"]);
          const callbackPage = await get({}, {}, webCallback.pathname);
          expect(callbackPage.status).toBe(200);
          expect(await callbackPage.text()).toContain("BroadcastChannel");
        }),
      ({ dispose }) => Effect.promise(dispose),
    );
  }).pipe(
    Effect.provide(
      ServerSecretStore.layer.pipe(
        Layer.provide(layerConfig),
        Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodePlatformCrypto.layer)),
      ),
    ),
  ),
);

it.effect("reports expired and revoked sessions on 401 without revealing unverified tokens", () =>
  Effect.gen(function* () {
    const services = yield* Layer.build(
      HttpRouter.serve(layerRoutes, { disableListenLog: true, disableLogger: true }).pipe(
        Layer.provideMerge(layerEnvironmentAuth),
        Layer.provide(ServerSecretStore.layer.pipe(Layer.provide(layerConfig))),
        Layer.provideMerge(NodeHttpServer.layerTest),
      ),
    );
    const serverAuth = Context.get(services, EnvironmentAuth.EnvironmentAuth);
    const client = Context.get(services, HttpClient.HttpClient);

    const expired = yield* serverAuth.issueSession();
    const revoked = yield* serverAuth.issueSession();
    yield* serverAuth.revokeSession(revoked.sessionId);

    const ticket = (authorization: string) =>
      client
        .execute(
          HttpClientRequest.post("/api/auth/websocket-ticket/rpc").pipe(
            HttpClientRequest.setHeader("authorization", authorization),
          ),
        )
        .pipe(
          Effect.flatMap((response) =>
            response.json.pipe(Effect.map((body) => ({ status: response.status, body }))),
          ),
        );

    const revokedReply = yield* ticket(`Bearer ${revoked.token}`);
    expect(revokedReply.status).toBe(401);
    expect(revokedReply.body).toMatchObject({
      code: "auth_invalid",
      reason: "invalid_credential",
      credentialFailureReason: "session_revoked",
    });

    yield* TestClock.adjust("31 days");
    const expiredReply = yield* ticket(`Bearer ${expired.token}`);
    expect(expiredReply.status).toBe(401);
    expect(expiredReply.body).toMatchObject({
      code: "auth_invalid",
      reason: "invalid_credential",
      credentialFailureReason: "session_expired",
    });

    const forgedReply = yield* ticket("Bearer forged.token");
    expect(forgedReply.status).toBe(401);
    expect(forgedReply.body).toMatchObject({
      code: "auth_invalid",
      reason: "invalid_credential",
    });
    expect(forgedReply.body).not.toHaveProperty("credentialFailureReason");
  }).pipe(Effect.provide(Layer.mergeAll(NodeServices.layer, NodePlatformCrypto.layer))),
);
