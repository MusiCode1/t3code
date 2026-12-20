export interface ClientCertificate {
  readonly fingerprint: string;
  readonly validStart: number;
  readonly validExpiry: number;
}

export function clientCertificateIssuerPaths(
  value: string | undefined,
): ReadonlyMap<string, string> {
  const issuers = new Map<string, string>();
  if (value === undefined) return issuers;

  let entries: unknown;
  try {
    entries = JSON.parse(value);
  } catch {
    return issuers;
  }
  if (!entries || typeof entries !== "object" || Array.isArray(entries)) return issuers;
  for (const [site, path] of Object.entries(entries)) {
    const url = URL.parse(site);
    if (
      url?.protocol === "https:" &&
      url.origin === site &&
      typeof path === "string" &&
      path.trim()
    ) {
      issuers.set(url.origin, path);
    }
  }
  return issuers;
}

export function selectClientCertificate<T extends ClientCertificate>(input: {
  readonly certificates: ReadonlyArray<T>;
  readonly nowSeconds: number;
  readonly matchesIssuer: (certificate: T) => boolean;
}): T | undefined {
  let selected: T | undefined;
  for (const cert of input.certificates) {
    if (
      cert.validStart <= input.nowSeconds &&
      input.nowSeconds < cert.validExpiry &&
      input.matchesIssuer(cert) &&
      (selected === undefined ||
        cert.validExpiry > selected.validExpiry ||
        (cert.validExpiry === selected.validExpiry && cert.fingerprint < selected.fingerprint))
    ) {
      selected = cert;
    }
  }
  return selected;
}
