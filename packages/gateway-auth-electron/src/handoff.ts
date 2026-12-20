// oxlint-disable-next-line effecttsgo/node-builtin-import -- the Electron adapter implements the native handoff using Node's existing ECDH and AES-GCM APIs.
import * as NodeCrypto from "node:crypto";
import { accessTokenExpiry, callbackPayload } from "@t3tools/gateway-auth-cloudflare/client/driver";
import { handoffPath } from "@t3tools/gateway-auth-core/core";
import { validAccessToken } from "./accessCredentials.ts";

function decodeBase64Url(part: string | undefined) {
  if (!part || !/^[\w-]+$/.test(part)) throw new Error("Invalid Access handoff");
  const decoded = Buffer.from(part, "base64url");
  if (decoded.toString("base64url") !== part) throw new Error("Invalid Access handoff");
  return decoded;
}

export function createHandoff(origin: string) {
  const { privateKey, publicKey } = NodeCrypto.generateKeyPairSync("ec", {
    namedCurve: "prime256v1",
  });
  const pub = publicKey.export({ format: "der", type: "spki" }).toString("base64url");
  const state = NodeCrypto.randomBytes(32).toString("base64url");
  const code = NodeCrypto.createHash("sha256").update(`${pub}.${state}`).digest("hex").slice(0, 6);
  return {
    code: code.toUpperCase(),
    url: `${origin}${handoffPath}?${new URLSearchParams({ pub, state })}`,
    read(callback: string, now: number): { pairingCredential: string; accessToken: string } {
      const payload = callbackPayload(callback, state);
      const parts = payload?.split(".");
      if (parts?.length !== 3) throw new Error("Invalid Access callback");
      const der = decodeBase64Url(parts[0]);
      const iv = decodeBase64Url(parts[1]);
      const encrypted = decodeBase64Url(parts[2]);
      if (der.length !== 91 || iv.length !== 12 || encrypted.length <= 16) {
        throw new Error("Invalid Access handoff");
      }

      const peerKey = NodeCrypto.createPublicKey({ key: der, format: "der", type: "spki" });
      if (
        peerKey.asymmetricKeyType !== "ec" ||
        peerKey.asymmetricKeyDetails?.namedCurve !== "prime256v1"
      ) {
        throw new Error("Invalid Access handoff");
      }
      const secret = NodeCrypto.diffieHellman({ privateKey, publicKey: peerKey });
      const key = Buffer.from(
        NodeCrypto.hkdfSync("sha256", secret, state, "t3-access-handoff-v1", 32),
      );
      const decipher = NodeCrypto.createDecipheriv("aes-256-gcm", key, iv);
      decipher.setAAD(Buffer.from(state));
      decipher.setAuthTag(encrypted.subarray(-16));
      const value: unknown = JSON.parse(
        Buffer.concat([decipher.update(encrypted.subarray(0, -16)), decipher.final()]).toString(
          "utf8",
        ),
      );
      if (
        typeof value !== "object" ||
        value === null ||
        !("pairingCredential" in value) ||
        typeof value.pairingCredential !== "string" ||
        !value.pairingCredential ||
        !("accessToken" in value) ||
        !validAccessToken(value.accessToken) ||
        accessTokenExpiry(value.accessToken) <= now
      ) {
        throw new Error("Invalid Access credentials");
      }
      return { pairingCredential: value.pairingCredential, accessToken: value.accessToken };
    },
  };
}
