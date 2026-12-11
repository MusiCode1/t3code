import { requireOptionalNativeModule } from "expo";
import { CryptoDigestAlgorithm, digestStringAsync } from "expo-crypto";
import * as SecureStore from "expo-secure-store";
import { openAuthSessionAsync } from "expo-web-browser";
import type { AccessHandoffNative } from "./accessHandoffNative.ts";

const native =
  requireOptionalNativeModule<
    Pick<
      AccessHandoffNative,
      "start" | "cancel" | "decrypt" | "setTransportToken" | "setWebViewCookie"
    >
  >("T3AccessHandoff");

export const accessHandoffNative: AccessHandoffNative | null = native && {
  start: () => native.start(),
  cancel: () => native.cancel(),
  decrypt: (state, payload) => native.decrypt(state, payload),
  setTransportToken: (origin, token, expiresAt) =>
    native.setTransportToken(origin, token, expiresAt),
  setWebViewCookie: (origin, token, expiresAt) => native.setWebViewCookie(origin, token, expiresAt),
  sha256: (value) => digestStringAsync(CryptoDigestAlgorithm.SHA256, value),
  load: SecureStore.getItemAsync,
  store: SecureStore.setItemAsync,
  remove: SecureStore.deleteItemAsync,
  async openBrowser(url, callback) {
    const result = await openAuthSessionAsync(url, callback);
    return result.type === "success" ? result.url : null;
  },
};
