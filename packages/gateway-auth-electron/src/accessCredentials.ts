import { accessTokenExpiry } from "@t3tools/gateway-auth-cloudflare/client/driver";
import { secureOrigin } from "@t3tools/gateway-auth-core/core";

type CredentialStatus = "missing" | "active" | "expired" | "unavailable";

interface CredentialProtection {
  readonly isEncryptionAvailable: () => boolean;
  readonly encryptString: (value: string) => Buffer;
  readonly decryptString: (value: Buffer) => string;
}

export interface CredentialFile {
  readonly read: () => Promise<string | null>;
  readonly write: (contents: string) => Promise<void>;
}

export function validAccessToken(value: unknown): value is string {
  return (
    typeof value === "string" && /^[\w.-]{1,32768}$/.test(value) && accessTokenExpiry(value) > 0
  );
}

export async function createAccessCredentials(
  file: CredentialFile,
  protection: CredentialProtection,
  now: () => number,
) {
  let records: Map<string, string> | undefined;
  let writes = Promise.resolve();
  try {
    if (protection.isEncryptionAvailable()) {
      const sealed = await file.read();
      const entries: unknown =
        sealed === null ? [] : JSON.parse(protection.decryptString(Buffer.from(sealed, "base64")));
      if (!Array.isArray(entries)) throw new Error("Invalid Access credential store");
      const loaded = new Map<string, string>();
      for (const entry of entries) {
        if (
          !Array.isArray(entry) ||
          entry.length !== 2 ||
          typeof entry[0] !== "string" ||
          secureOrigin(entry[0]) !== entry[0] ||
          !validAccessToken(entry[1])
        ) {
          throw new Error("Invalid Access credential store");
        }
        loaded.set(entry[0], entry[1]);
      }
      records = loaded;
    }
  } catch {
    // Preserve the encrypted file if the keyring is inaccessible or its contents are unreadable.
  }

  function assertAvailable() {
    if (records === undefined || !protection.isEncryptionAvailable()) {
      throw new Error("Secure storage is unavailable");
    }
    return records;
  }

  function update(transform: (next: Map<string, string>) => boolean) {
    const written = writes.then(async () => {
      const next = new Map(assertAvailable());
      if (transform(next)) {
        await file.write(protection.encryptString(JSON.stringify([...next])).toString("base64"));
        records = next;
      }
    });
    writes = written.catch(() => undefined);
    return written;
  }

  return {
    status(url: string): CredentialStatus {
      const origin = secureOrigin(url);
      if (origin === null) return "missing";
      if (records === undefined) return "unavailable";
      const token = records.get(origin);
      return token === undefined
        ? "missing"
        : accessTokenExpiry(token) > now()
          ? "active"
          : "expired";
    },
    token(url: string): string | undefined {
      const origin = secureOrigin(url);
      if (origin === null) return undefined;
      const token = records?.get(origin);
      return token !== undefined && accessTokenExpiry(token) > now() ? token : undefined;
    },
    assertAvailable,
    save(origin: string, token: string, stillCurrent: () => boolean) {
      return update((next) => {
        if (!stillCurrent()) throw new Error("Access sign-in ended");
        if (
          secureOrigin(origin) !== origin ||
          !validAccessToken(token) ||
          accessTokenExpiry(token) <= now()
        ) {
          throw new Error("Invalid Access credentials");
        }
        next.set(origin, token);
        return true;
      });
    },
    forget(url: string) {
      const origin = secureOrigin(url);
      return origin === null || records === undefined
        ? Promise.resolve()
        : update((next) => next.delete(origin));
    },
  };
}
