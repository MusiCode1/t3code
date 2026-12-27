// oxlint-disable effecttsgo/node-builtin-import -- Node provides the server side of the native ECDH protocol.
import * as NodeCrypto from "node:crypto";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import type * as HttpServerRequest from "effect/http/HttpServerRequest";

import * as ExternalIdentity from "./ExternalIdentity.ts";

class HandoffRejected extends Schema.TaggedError<HandoffRejected>()("HandoffRejected", {
  reason: Schema.Literals([
    "disabled",
    "unauthenticated",
    "invalid",
    "forbidden",
    "replayed",
    "busy",
  ]),
}) {}

class HandoffDeliveryFailed extends Schema.TaggedError<HandoffDeliveryFailed>()(
  "HandoffDeliveryFailed",
  { step: Schema.Literals(["pair", "encrypt"]), cause: Schema.Defect() },
) {}

type HandoffInput = {
  readonly request: HttpServerRequest.HttpServerRequest;
  readonly providerId?: string;
  readonly data:
    | { readonly kind: "invalid" }
    | {
        readonly kind: "begin";
        readonly pub: string;
        readonly state: string;
        /** The web client to return to. Without one, the native app receives the result. */
        readonly webOrigin?: string;
      }
    | {
        readonly kind: "complete";
        readonly sameOriginForm: boolean;
        readonly readForm: Effect.Effect<URLSearchParams | null>;
      };
};

type HandoffResult =
  | {
      readonly kind: "confirm";
      readonly csrf: string;
      readonly email: string;
      readonly code: string;
      readonly webOrigin?: string;
    }
  | { readonly kind: "denied"; readonly state: string; readonly webOrigin?: string }
  | {
      readonly kind: "delivered";
      readonly payload: string;
      readonly state: string;
      readonly webOrigin?: string;
    };

export class ExternalIdentityHandoff extends Context.Service<
  ExternalIdentityHandoff,
  {
    readonly handoff: (
      input: HandoffInput,
    ) => Effect.Effect<HandoffResult, HandoffRejected | HandoffDeliveryFailed>;
  }
>()("@t3tools/gateway-auth-core/server/ExternalIdentityHandoff") {}

const ttl = 5 * 60 * 1000;

function parseHandoffKey(pub: string) {
  if (!/^[\w-]{122}$/.test(pub)) return undefined;
  try {
    const der = Buffer.from(pub, "base64url");
    if (der.toString("base64url") !== pub) return undefined;
    const key = NodeCrypto.createPublicKey({ key: der, format: "der", type: "spki" });
    if (key.asymmetricKeyType === "ec" && key.asymmetricKeyDetails?.namedCurve === "prime256v1") {
      return key;
    }
  } catch {
    return undefined;
  }
}

export function handoffCode(pub: string, state: string) {
  return NodeCrypto.createHash("sha256")
    .update(`${pub}.${state}`)
    .digest("hex")
    .slice(0, 6)
    .toUpperCase();
}

function encryptHandoff(
  recipient: NonNullable<ReturnType<typeof parseHandoffKey>>,
  state: string,
  credentials: { pairingCredential: string; accessToken?: string },
) {
  const { privateKey, publicKey } = NodeCrypto.generateKeyPairSync("ec", {
    namedCurve: "prime256v1",
  });
  const sharedSecret = NodeCrypto.diffieHellman({ privateKey, publicKey: recipient });
  const key = Buffer.from(
    NodeCrypto.hkdfSync("sha256", sharedSecret, state, "t3-access-handoff-v1", 32),
  );
  const iv = NodeCrypto.randomBytes(12);
  const cipher = NodeCrypto.createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(Buffer.from(state));
  const ciphertext = Buffer.concat([
    cipher.update(JSON.stringify(credentials), "utf8"),
    cipher.final(),
    cipher.getAuthTag(),
  ]);
  return [publicKey.export({ format: "der", type: "spki" }), iv, ciphertext]
    .map((part) => part.toString("base64url"))
    .join(".");
}

export type IssuePairingCredential<PairError> = (input: {
  readonly ttl: Duration.Duration;
  readonly label: string;
  readonly subject: string;
}) => Effect.Effect<{ readonly credential: string }, PairError>;

const make = Effect.fn("ExternalIdentityHandoff.make")(function* <PairError>(
  issuePairingCredential: IssuePairingCredential<PairError>,
  webOrigins: ReadonlySet<string>,
) {
  const providers = (yield* ExternalIdentity.ExternalIdentity).filter(
    (provider) => provider.handoffToken,
  );
  const pending = new Map<
    string,
    {
      pub: string;
      state: string;
      providerId: string;
      subject: string;
      email: string;
      expires: number;
      webOrigin?: string;
    }
  >();
  const usedStates = new Map<string, number>();
  const usedKeys = new Map<string, number>();

  const handoff = Effect.fn("ExternalIdentityHandoff.handoff")(function* ({
    request,
    providerId,
    data,
  }: HandoffInput) {
    const match = yield* ExternalIdentity.verifyRequest(
      providerId === undefined
        ? providers
        : providers.filter((provider) => provider.id === providerId),
      request,
    );
    if (Option.isNone(match)) {
      const configured = providers.some(
        (provider) => providerId === undefined || provider.id === providerId,
      );
      return yield* new HandoffRejected({ reason: configured ? "unauthenticated" : "disabled" });
    }
    const { provider, identity } = match.value;
    const accessToken = provider.handoffToken?.(request);
    if (!accessToken) return yield* new HandoffRejected({ reason: "unauthenticated" });
    if (data.kind === "invalid") return yield* new HandoffRejected({ reason: "invalid" });
    const now = yield* Clock.currentTimeMillis;
    for (const [csrf, entry] of pending) {
      if (entry.expires <= now) pending.delete(csrf);
    }
    for (const used of [usedStates, usedKeys]) {
      for (const [value, expires] of used) {
        if (expires <= now) used.delete(value);
      }
    }

    if (data.kind === "begin") {
      const { pub, state } = data;
      const web = data.webOrigin === undefined ? {} : { webOrigin: data.webOrigin };
      if (!parseHandoffKey(pub) || !/^[\w-]{43}$/.test(state))
        return yield* new HandoffRejected({ reason: "invalid" });
      if (web.webOrigin !== undefined && !webOrigins.has(web.webOrigin))
        return yield* new HandoffRejected({ reason: "forbidden" });
      if (usedStates.has(state) || usedKeys.has(pub))
        return yield* new HandoffRejected({ reason: "replayed" });
      if (pending.size >= 1024) return yield* new HandoffRejected({ reason: "busy" });
      const csrf = NodeCrypto.randomBytes(32).toString("base64url");
      pending.set(csrf, {
        pub,
        state,
        providerId: provider.id,
        subject: identity.subject,
        email: identity.email,
        expires: now + ttl,
        ...web,
      });
      return {
        kind: "confirm",
        csrf,
        email: identity.email,
        code: handoffCode(pub, state),
        ...web,
      } as const;
    }

    if (!data.sameOriginForm) return yield* new HandoffRejected({ reason: "forbidden" });
    const form = yield* data.readForm;
    if (!form) return yield* new HandoffRejected({ reason: "invalid" });
    const csrf = form.get("csrf") ?? "";
    const entry = pending.get(csrf);
    const approvedAt = yield* Clock.currentTimeMillis;
    if (
      !entry ||
      entry.expires <= approvedAt ||
      entry.providerId !== provider.id ||
      entry.subject !== identity.subject ||
      entry.email !== identity.email
    ) {
      return yield* new HandoffRejected({ reason: "forbidden" });
    }
    pending.delete(csrf);
    const web = entry.webOrigin === undefined ? {} : { webOrigin: entry.webOrigin };
    if (form.get("decision") === "deny") {
      return { kind: "denied", state: entry.state, ...web } as const;
    }
    if (form.get("decision") !== "approve")
      return yield* new HandoffRejected({ reason: "invalid" });
    if (usedStates.has(entry.state) || usedKeys.has(entry.pub))
      return yield* new HandoffRejected({ reason: "replayed" });
    if (usedStates.size >= 8192) return yield* new HandoffRejected({ reason: "busy" });
    const key = parseHandoffKey(entry.pub);
    if (!key) return yield* new HandoffRejected({ reason: "invalid" });
    const replayDeadline = approvedAt + ttl;
    usedStates.set(entry.state, replayDeadline);
    usedKeys.set(entry.pub, replayDeadline);
    const pairing = yield* issuePairingCredential({
      ttl: Duration.minutes(1),
      label: `${entry.email} (${provider.label}, ${entry.webOrigin === undefined ? "mobile" : "web"})`,
      subject: provider.id,
    }).pipe(Effect.mapError((cause) => new HandoffDeliveryFailed({ step: "pair", cause })));
    const payload = yield* Effect.try({
      try: () =>
        encryptHandoff(key, entry.state, {
          pairingCredential: pairing.credential,
          // A browser keeps the gateway's own HttpOnly cookie, so the page never sees this token.
          ...(entry.webOrigin === undefined ? { accessToken } : {}),
        }),
      catch: (cause) => new HandoffDeliveryFailed({ step: "encrypt", cause }),
    });
    yield* Effect.logInfo("Approved external identity handoff", {
      provider: provider.id,
      email: entry.email,
      client: entry.webOrigin ?? "mobile",
    });
    return { kind: "delivered", payload, state: entry.state, ...web } as const;
  });
  return ExternalIdentityHandoff.of({ handoff });
});

export const layer = <PairError>(
  issuePairingCredential: IssuePairingCredential<PairError>,
  webOrigins: ReadonlySet<string>,
) => Layer.effect(ExternalIdentityHandoff, make(issuePairingCredential, webOrigins));
