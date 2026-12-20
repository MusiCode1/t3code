import { msg } from "gt-react-native";

export const cloudflareAccessMessages = {
  title: msg("Sign in with Cloudflare Access"),
  code: (code: string) => msg`Cloudflare Access confirmation code: ${{ code }}`,
  error: msg("Could not sign in with Cloudflare Access."),
};

export const gatewaySignInRequired = msg("This address requires gateway sign-in.");
export const invalidGatewayAddress = msg(
  "Enter a valid HTTPS address to sign in through the gateway.",
);
export const confirmGatewayCode = (code: string) =>
  msg`Only approve the request if the browser shows this code: ${{ code }}`;
