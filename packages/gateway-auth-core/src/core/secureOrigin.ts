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
