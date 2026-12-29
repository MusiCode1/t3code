import type { serverBuildDefines } from "../../../scripts/lib/server-build-defines.ts";

export function bunDefines(): typeof serverBuildDefines & { __T3_BUN_AOT__: string };
export const targets: readonly string[];
export function adapt(path: string, source: string): string;
