import { expect, it } from "vite-plus/test";
import { shouldHandleAppLink } from "./appLinking";

it.each([
  "t3code://expo-development-client/?url=x",
  "t3code://expo-sharing/anything",
  "t3code://cloudflare-access/callback?payload=fixture&state=fixture",
])("ignores lifecycle URL %s", (url) => {
  expect(shouldHandleAppLink(url, true)).toBe(false);
});
