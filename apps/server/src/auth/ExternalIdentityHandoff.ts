// @effect-diagnostics nodeBuiltinImport:off -- Node implements the server side of the native ECDH protocol.
import * as NodeCrypto from "node:crypto";
import * as Clock from "effect/Clock";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";
import { requestUrl } from "../requestUrl.ts";
import { id as cloudflareAccessId } from "./CloudflareAccess.ts";
import * as ExternalIdentity from "./ExternalIdentity.ts";
import * as EnvironmentAuth from "./EnvironmentAuth.ts";

const path = "/api/auth/external/handoff";
const legacyPath = "/api/auth/cloudflare-access/handoff";
const callback = "t3code://cloudflare-access/callback";
const ttl = 5 * 60 * 1000;
const headers = {
  "cache-control": "no-store",
  // `no-referrer` makes browsers send `Origin: null` on the form POST, which the origin check rejects.
  "referrer-policy": "same-origin",
  "content-security-policy":
    "default-src 'none'; form-action 'self' t3code:; frame-ancestors 'none'",
  "x-content-type-options": "nosniff",
};

export function parseHandoffKey(pub: string) {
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

export function encryptHandoff(
  recipient: NonNullable<ReturnType<typeof parseHandoffKey>>,
  state: string,
  credentials: { pairingCredential: string; accessToken: string },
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

function escapeHtml(text: string) {
  return text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}

const failure = (status: number) => HttpServerResponse.empty({ status, headers });

export const route = HttpRouter.use(
  Effect.fnUntraced(function* (router) {
    const providers = (yield* ExternalIdentity.ExternalIdentity).filter(
      (provider) => provider.handoffToken,
    );
    const legacyProviders = providers.filter((provider) => provider.id === cloudflareAccessId);
    const auth = yield* EnvironmentAuth.EnvironmentAuth;
    const pending = new Map<
      string,
      {
        pub: string;
        state: string;
        providerId: string;
        subject: string;
        email: string;
        expires: number;
      }
    >();
    const usedStates = new Map<string, number>();
    const usedKeys = new Map<string, number>();

    const handler = Effect.fn("ExternalIdentityHandoff.handle")(function* (
      formPath: string,
      candidates: ReadonlyArray<ExternalIdentity.Provider>,
    ) {
      if (candidates.length === 0) return failure(404);
      const request = yield* HttpServerRequest.HttpServerRequest;
      const match = yield* ExternalIdentity.verifyRequest(candidates, request);
      if (Option.isNone(match)) return failure(401);
      const { provider, identity } = match.value;
      const accessToken = provider.handoffToken?.(request);
      if (!accessToken) return failure(401);
      const url = Option.getOrUndefined(requestUrl(request));
      if (!url) return failure(400);
      const now = yield* Clock.currentTimeMillis;
      for (const [csrf, entry] of pending) {
        if (entry.expires <= now) pending.delete(csrf);
      }
      for (const used of [usedStates, usedKeys]) {
        for (const [value, expires] of used) {
          if (expires <= now) used.delete(value);
        }
      }

      if (request.method === "GET") {
        const pub = url.searchParams.get("pub") ?? "";
        const state = url.searchParams.get("state") ?? "";
        if (!parseHandoffKey(pub) || !/^[\w-]{43}$/.test(state)) return failure(400);
        if (usedStates.has(state) || usedKeys.has(pub)) return failure(409);
        if (pending.size >= 1024) return failure(429);
        const csrf = NodeCrypto.randomBytes(32).toString("base64url");
        pending.set(csrf, {
          pub,
          state,
          providerId: provider.id,
          subject: identity.subject,
          email: identity.email,
          expires: now + ttl,
        });
        return HttpServerResponse.text(
          `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>T3 Code sign-in</title><h1>T3 Code sign-in</h1><p>T3 Code requests access as <!--email_off-->${escapeHtml(identity.email)}<!--/email_off-->.</p><p>Approve only if this code matches the one shown in the app.</p><p><strong>${handoffCode(pub, state)}</strong></p><form method="post" action="${formPath}"><input type="hidden" name="csrf" value="${csrf}"><button name="decision" value="approve">Approve</button> <button name="decision" value="deny">Deny</button></form></html>`,
          { headers, contentType: "text/html; charset=utf-8" },
        );
      }

      if (
        request.headers.origin !== url.origin ||
        request.headers["content-type"]?.split(";")[0] !== "application/x-www-form-urlencoded" ||
        !/^\d{1,3}$/.test(request.headers["content-length"] ?? "")
      )
        return failure(403);
      const body = yield* request.text.pipe(Effect.option);
      if (Option.isNone(body) || body.value.length > 999) return failure(400);
      const form = new URLSearchParams(body.value);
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
        return failure(403);
      }
      pending.delete(csrf);
      if (form.get("decision") === "deny") {
        return HttpServerResponse.text("Sign-in denied.", { headers });
      }
      if (form.get("decision") !== "approve") return failure(400);
      if (usedStates.has(entry.state) || usedKeys.has(entry.pub)) return failure(409);
      if (usedStates.size >= 8192) return failure(429);
      const key = parseHandoffKey(entry.pub);
      if (!key) return failure(400);
      const replayDeadline = approvedAt + ttl;
      usedStates.set(entry.state, replayDeadline);
      usedKeys.set(entry.pub, replayDeadline);
      const pairing = yield* auth
        .createPairingLink({
          ttl: Duration.minutes(1),
          label: `${entry.email} (${provider.label}, mobile)`,
          subject: provider.id,
        })
        .pipe(Effect.option);
      if (Option.isNone(pairing)) return failure(500);
      const payload = yield* Effect.try({
        try: () =>
          encryptHandoff(key, entry.state, {
            pairingCredential: pairing.value.credential,
            accessToken,
          }),
        catch: () => undefined,
      }).pipe(Effect.option);
      if (Option.isNone(payload)) return failure(500);
      yield* Effect.logInfo("Approved external identity mobile handoff", {
        provider: provider.id,
        email: entry.email,
      });
      return HttpServerResponse.redirect(
        `${callback}?${new URLSearchParams({ payload: payload.value, state: entry.state })}`,
        { status: 303, headers },
      );
    });
    for (const [formPath, candidates] of [
      [path, providers],
      [legacyPath, legacyProviders],
    ] as const) {
      const handle = handler(formPath, candidates);
      yield* router.add("GET", formPath, handle);
      yield* router.add("POST", formPath, handle);
    }
  }),
);
