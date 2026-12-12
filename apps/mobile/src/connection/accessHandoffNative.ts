export interface AccessHandoffNative {
  start(): { pub: string; state: string };
  cancel(): void;
  decrypt(state: string, payload: string): string;
  setTransportToken(origin: string, token: string | null, expiresAt: number): void;
  setWebViewCookie(origin: string, token: string | null, expiresAt: number): Promise<void>;
  sha256(value: string): Promise<string>;
  load(key: string): Promise<string | null>;
  store(key: string, value: string): Promise<void>;
  remove(key: string): Promise<void>;
  openBrowser(url: string, callback: string): Promise<string | null>;
}

export const accessHandoffNative: AccessHandoffNative | null = null;
