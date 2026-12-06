import type { Msg } from "gt-react-native";

export type GatewayResponse = Pick<Response, "headers" | "status" | "url">;

export interface GatewayAuth {
  readonly id: string;
  readonly isAvailable: () => boolean;
  readonly supports: (url: string) => boolean;
  readonly detect: (response: GatewayResponse) => boolean;
  readonly signIn: <A>(
    url: string,
    approveCode: (code: string) => Promise<boolean>,
    pair: (origin: string, credential: string) => Promise<A | null>,
  ) => Promise<A | null>;
  readonly headers: (url: string) => Record<string, string>;
  readonly cookies: (url: string) => Promise<boolean>;
  readonly expiry: (url: string) => Promise<number | null>;
  readonly forget: (url: string) => Promise<void>;
  readonly isCallback: (url: string) => boolean;
  readonly messages: {
    readonly title: Msg | string;
    readonly code: (code: string) => Msg | string;
    readonly error: Msg | string;
  };
}

export function secureOrigin(url: string): string | null {
  try {
    const target = new URL(url);
    if (target.username || target.password) return null;
    if (target.protocol === "https:") return target.origin;
    if (target.protocol === "wss:") return `https://${target.host}`;
  } catch {
    return null;
  }
  return null;
}
