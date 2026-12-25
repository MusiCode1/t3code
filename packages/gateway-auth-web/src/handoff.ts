import { handoffPath, readWebCallback, webOriginParam } from "@t3tools/gateway-auth-core/core";

const utf8 = new TextEncoder();

function encodeBase64Url(bytes: Uint8Array) {
  return btoa(String.fromCharCode(...bytes))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replaceAll("=", "");
}

function decodeBase64Url(part: string | undefined) {
  if (!part || !/^[\w-]+$/.test(part)) throw new Error("Invalid Access handoff");
  return Uint8Array.from(atob(part.replaceAll("-", "+").replaceAll("_", "/")), (char) =>
    char.charCodeAt(0),
  );
}

/** The browser side of `ExternalIdentityHandoff`: a one-use key pair and the code the user compares. */
export async function createWebHandoff(origin: string, webOrigin: string) {
  const { subtle } = crypto;
  const keys = await subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, false, [
    "deriveBits",
  ]);
  const pub = encodeBase64Url(new Uint8Array(await subtle.exportKey("spki", keys.publicKey)));
  const state = encodeBase64Url(crypto.getRandomValues(new Uint8Array(32)));
  const digest = new Uint8Array(await subtle.digest("SHA-256", utf8.encode(`${pub}.${state}`)));
  const code = Array.from(digest.subarray(0, 3), (byte) => byte.toString(16).padStart(2, "0"));

  async function decrypt(payload: string) {
    const parts = payload.split(".");
    if (parts.length !== 3) throw new Error("Invalid Access callback");
    const [der, iv, encrypted] = parts.map(decodeBase64Url) as [
      Uint8Array<ArrayBuffer>,
      Uint8Array<ArrayBuffer>,
      Uint8Array<ArrayBuffer>,
    ];
    const peer = await subtle.importKey(
      "spki",
      der,
      { name: "ECDH", namedCurve: "P-256" },
      false,
      [],
    );
    const secret = await subtle.deriveBits({ name: "ECDH", public: peer }, keys.privateKey, 256);
    const key = await subtle.deriveKey(
      {
        name: "HKDF",
        hash: "SHA-256",
        salt: utf8.encode(state),
        info: utf8.encode("t3-access-handoff-v1"),
      },
      await subtle.importKey("raw", secret, "HKDF", false, ["deriveKey"]),
      { name: "AES-GCM", length: 256 },
      false,
      ["decrypt"],
    );
    const value: unknown = JSON.parse(
      new TextDecoder().decode(
        await subtle.decrypt(
          { name: "AES-GCM", iv, additionalData: utf8.encode(state) },
          key,
          encrypted,
        ),
      ),
    );
    if (
      typeof value !== "object" ||
      value === null ||
      !("pairingCredential" in value) ||
      typeof value.pairingCredential !== "string" ||
      !value.pairingCredential
    )
      throw new Error("Invalid Access credentials");
    return value.pairingCredential;
  }

  return {
    state,
    code: code.join("").toUpperCase(),
    url: `${origin}${handoffPath}?${new URLSearchParams({ pub, state, [webOriginParam]: webOrigin })}`,
    /** The pairing credential, null when denied, or undefined for another sign-in's message. */
    async read(message: unknown): Promise<string | null | undefined> {
      const result = readWebCallback(message, state);
      if (result === null) return undefined;
      return result.kind === "denied" ? null : decrypt(result.payload);
    },
  };
}
