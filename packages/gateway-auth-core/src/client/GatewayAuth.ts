export type GatewayResponse = Pick<Response, "headers" | "status" | "url">;

export interface GatewayAuth<Message = string> {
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
    readonly title: Message;
    readonly code: (code: string) => Message;
    readonly error: Message;
  };
}
