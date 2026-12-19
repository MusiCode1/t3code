// fork(gateway-auth): disable the Android handoff on unsupported platforms.
import type { AccessHandoffPorts } from "@t3tools/gateway-auth-cloudflare/client/handoff-ports";

export type AccessHandoffNative = AccessHandoffPorts;
export const accessHandoffNative: AccessHandoffNative | null = null;
