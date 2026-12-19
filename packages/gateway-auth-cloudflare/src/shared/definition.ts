export const cloudflareAccessId = "cloudflare-access";
export const legacyHandoff = {
  path: "/api/auth/cloudflare-access/handoff",
  providerId: cloudflareAccessId,
} as const;
export const cloudflareAccessCallback = "t3code://cloudflare-access/callback";
