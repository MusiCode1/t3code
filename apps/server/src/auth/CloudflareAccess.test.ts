// @effect-diagnostics nodeBuiltinImport:off - Tests sign Access assertions with Node's RSA keys.
import * as NodeCrypto from "node:crypto";
import * as NodePlatformCrypto from "@effect/platform-node/NodeCrypto";
import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as TestClock from "effect/testing/TestClock";
import { HttpClient, HttpClientResponse, HttpServerRequest } from "effect/http";

import {
  CLOUDFLARE_ACCESS_ASSERTION_HEADER,
  CloudflareAccess,
  make,
  parseCloudflareAccessSettings,
} from "./CloudflareAccess.ts";

const TEAM = "example.cloudflareaccess.com";
const AUD = "aud-tag";
const settings = parseCloudflareAccessSettings({
  teamDomain: `https://${TEAM}/`,
  audiences: ` ${AUD}, other-aud `,
})!;

const keyPair = () => NodeCrypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
const trusted = keyPair();
const untrusted = keyPair();
const publicJwk = { ...trusted.publicKey.export({ format: "jwk" }), kid: "k1", alg: "RS256" };

const sign = (
  claims: Record<string, unknown>,
  privateKey: NodeCrypto.KeyObject = trusted.privateKey,
) => {
  const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
  const input = `${encode({ alg: "RS256", kid: "k1" })}.${encode(claims)}`;
  return `${input}.${NodeCrypto.sign("sha256", Buffer.from(input), privateKey).toString("base64url")}`;
};

// it.effect runs on a test clock; tokens and the clock share this instant.
const NOW_SECONDS = 1_800_000_000;
const now = () => NOW_SECONDS;
const validClaims = (overrides: Record<string, unknown> = {}) => ({
  iss: `https://${TEAM}`,
  aud: [AUD],
  email: "owner@example.com",
  iat: now(),
  exp: now() + 300,
  type: "app",
  ...overrides,
});

const requestWith = (token?: string) =>
  HttpServerRequest.fromWeb(
    new Request("https://t3.example.com/api/auth/session", {
      headers: token === undefined ? {} : { [CLOUDFLARE_ACCESS_ASSERTION_HEADER]: token },
    }),
  );

const certRequests: Array<string> = [];
const httpClient = HttpClient.make((request) => {
  certRequests.push(request.url);
  return Effect.succeed(
    HttpClientResponse.fromWeb(
      request,
      new Response(JSON.stringify({ keys: [publicJwk] }), {
        headers: { "content-type": "application/json" },
      }),
    ),
  );
});
const services = Layer.mergeAll(
  Layer.succeed(HttpClient.HttpClient, httpClient),
  NodePlatformCrypto.layer,
);

const verify = (token: string | undefined) =>
  Effect.gen(function* () {
    yield* TestClock.setTime(NOW_SECONDS * 1000);
    const access = yield* make(settings);
    return yield* access.verifyRequest(requestWith(token));
  });

describe("parseCloudflareAccessSettings", () => {
  it("needs both the team and the audience", () => {
    assert.isUndefined(parseCloudflareAccessSettings({ teamDomain: TEAM, audiences: undefined }));
    assert.isUndefined(parseCloudflareAccessSettings({ teamDomain: undefined, audiences: AUD }));
    assert.isUndefined(parseCloudflareAccessSettings({ teamDomain: TEAM, audiences: " , " }));
    assert.isUndefined(parseCloudflareAccessSettings({ teamDomain: "bad/host", audiences: AUD }));
  });

  it("normalizes the team domain and audience list", () => {
    assert.strictEqual(settings.teamDomain, TEAM);
    assert.deepStrictEqual(settings.audiences, [AUD, "other-aud"]);
  });
});

describe("CloudflareAccess", () => {
  it.effect("names the session after the email of any valid assertion", () =>
    Effect.gen(function* () {
      const identity = yield* verify(sign(validClaims({ email: "OWNER@example.com" })));
      assert.deepStrictEqual(identity, Option.some({ email: "owner@example.com" }));
      const other = yield* verify(sign(validClaims({ email: "someone@example.org" })));
      assert.deepStrictEqual(other, Option.some({ email: "someone@example.org" }));
      assert.include(certRequests, `https://${TEAM}/cdn-cgi/access/certs`);
    }).pipe(Effect.provide(services)),
  );

  it.effect("rejects requests without a usable assertion", () =>
    Effect.gen(function* () {
      const rejected = [
        undefined,
        "",
        "not-a-jwt",
        sign(validClaims({ email: undefined, common_name: "service-token.access" })),
        sign(validClaims({ aud: ["other-app"] })),
        sign(validClaims({ iss: "https://other.cloudflareaccess.com" })),
        sign(validClaims({ exp: now() - 60 })),
        sign(validClaims(), untrusted.privateKey),
      ];
      for (const token of rejected) {
        assert.isTrue(Option.isNone(yield* verify(token)), `accepted ${String(token)}`);
      }
    }).pipe(Effect.provide(services)),
  );

  it.effect("is off without settings and never reads the header", () =>
    Effect.gen(function* () {
      const access = yield* make(undefined);
      assert.isFalse(access.enabled);
      assert.isTrue(Option.isNone(yield* access.verifyRequest(requestWith(sign(validClaims())))));
    }).pipe(Effect.provide(services)),
  );

  it.effect("provides the service through its tag", () =>
    Effect.gen(function* () {
      const access = yield* CloudflareAccess;
      assert.isTrue(access.enabled);
    }).pipe(
      Effect.provide(Layer.effect(CloudflareAccess, make(settings)).pipe(Layer.provide(services))),
    ),
  );
});
