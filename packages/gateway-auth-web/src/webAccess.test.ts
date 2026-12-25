import * as NodeCrypto from "node:crypto";
import { webCallbackUrl, webHandoffChannel } from "@t3tools/gateway-auth-core/core";
import { afterEach, expect, it, vi } from "vite-plus/test";

import { createGatewayOrigins } from "./gatewayOrigins.ts";
import { createWebAccess } from "./webAccess.ts";

const gateway = "https://gateway.example.com";
const web = "https://web.example.com";

afterEach(() => vi.unstubAllGlobals());

function setup() {
  const values = new Map<string, string>();
  const storage = {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => void values.set(key, value),
  };
  const origins = createGatewayOrigins(storage);
  const open = vi.fn((_url: string): object | null => ({}));
  vi.stubGlobal("window", { open });
  vi.stubGlobal("location", { origin: web });
  return { access: createWebAccess(origins), origins, open, storage };
}

function send(fragment: string) {
  const channel = new BroadcastChannel(webHandoffChannel);
  // oxlint-disable-next-line unicorn/require-post-message-target-origin -- a BroadcastChannel has no target origin.
  channel.postMessage(fragment);
  channel.close();
}

function encrypt(url: URL, value: object) {
  const state = url.searchParams.get("state")!;
  const recipient = NodeCrypto.createPublicKey({
    key: Buffer.from(url.searchParams.get("pub")!, "base64url"),
    format: "der",
    type: "spki",
  });
  const sender = NodeCrypto.generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const secret = NodeCrypto.diffieHellman({ privateKey: sender.privateKey, publicKey: recipient });
  const key = NodeCrypto.hkdfSync("sha256", secret, state, "t3-access-handoff-v1", 32);
  const iv = NodeCrypto.randomBytes(12);
  const cipher = NodeCrypto.createCipheriv("aes-256-gcm", Buffer.from(key), iv);
  cipher.setAAD(Buffer.from(state));
  const data = [cipher.update(JSON.stringify(value)), cipher.final(), cipher.getAuthTag()];
  const payload = [
    sender.publicKey.export({ format: "der", type: "spki" }),
    iv,
    Buffer.concat(data),
  ]
    .map((part) => part.toString("base64url"))
    .join(".");
  return new URL(webCallbackUrl(web, state, { kind: "delivered", payload })).hash.slice(1);
}

it("returns the pairing credential and remembers the origin only after pairing", async () => {
  const { access, origins, open, storage } = setup();
  const attempt = await access.begin(gateway);
  const opened = access.open(attempt!.id);
  const url = new URL(open.mock.calls[0]![0]);
  expect(url.origin).toBe(gateway);
  expect(url.searchParams.get("web_origin")).toBe(web);
  const { searchParams } = url;
  expect(attempt!.code).toBe(
    NodeCrypto.createHash("sha256")
      .update(`${searchParams.get("pub")}.${searchParams.get("state")}`)
      .digest("hex")
      .slice(0, 6)
      .toUpperCase(),
  );
  expect(origins.covers(`${gateway}/api`)).toBe(false);
  send("state=another&denied=1");
  send(encrypt(url, { pairingCredential: "PAIRCODE" }));
  expect(await opened).toEqual({ origin: gateway, pairingCredential: "PAIRCODE" });
  expect(origins.covers(`${gateway}/api`)).toBe(true);
  expect(createGatewayOrigins(storage).covers(gateway)).toBe(false);

  expect(await access.finish(attempt!.id, true)).toBe(true);
  expect(createGatewayOrigins(storage).covers(`${gateway}/api`)).toBe(true);
  expect(origins.covers("https://other.example.com/api")).toBe(false);
  await access.forget(gateway);
  expect(createGatewayOrigins(storage).covers(gateway)).toBe(false);
});

it.each([
  ["denied", (url: URL) => send(`state=${url.searchParams.get("state")}&denied=1`)],
  ["cancelled", (_: URL, cancel: () => void) => cancel()],
])("sends no gateway cookie after a sign-in is %s", async (_, stop) => {
  const { access, origins, open } = setup();
  const attempt = await access.begin(gateway);
  const opened = access.open(attempt!.id);
  stop(new URL(open.mock.calls[0]![0]), () => void access.finish(attempt!.id, false));
  expect(await opened).toBeNull();
  expect(await access.finish(attempt!.id, true)).toBe(false);
  expect(origins.covers(gateway)).toBe(false);
  expect(await access.begin(gateway)).not.toBeNull();
});
