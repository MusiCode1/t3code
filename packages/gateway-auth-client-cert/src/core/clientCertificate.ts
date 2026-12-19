export interface ClientCertificate {
  readonly fingerprint: string;
  readonly issuerCert?: { readonly fingerprint: string };
  readonly validStart: number;
  readonly validExpiry: number;
}

function fingerprint(value: string) {
  return value.replaceAll(":", "").toLowerCase();
}

export function clientCertificateIssuers(value: string | undefined): ReadonlyMap<string, string> {
  const issuers = new Map<string, string>();
  if (value === undefined) return issuers;

  let entries: unknown;
  try {
    entries = JSON.parse(value);
  } catch {
    return issuers;
  }
  if (!entries || typeof entries !== "object" || Array.isArray(entries)) return issuers;
  for (const [site, issuer] of Object.entries(entries)) {
    const url = URL.parse(site);
    if (url?.protocol !== "https:" || url.origin !== site || typeof issuer !== "string") continue;
    const normalized = fingerprint(issuer);
    if (/^[0-9a-f]{64}$/.test(normalized)) issuers.set(url.origin, normalized);
  }
  return issuers;
}

export function selectClientCertificate<T extends ClientCertificate>(input: {
  readonly origin: string;
  readonly issuers: ReadonlyMap<string, string>;
  readonly certificates: ReadonlyArray<T>;
  readonly nowSeconds: number;
}): T | undefined {
  const issuer = input.issuers.get(input.origin);
  if (!issuer) return undefined;
  let selected: T | undefined;
  for (const cert of input.certificates) {
    if (
      cert.issuerCert &&
      fingerprint(cert.issuerCert.fingerprint) === issuer &&
      cert.validStart <= input.nowSeconds &&
      input.nowSeconds < cert.validExpiry &&
      (selected === undefined ||
        cert.validExpiry > selected.validExpiry ||
        (cert.validExpiry === selected.validExpiry && cert.fingerprint < selected.fingerprint))
    ) {
      selected = cert;
    }
  }
  return selected;
}
