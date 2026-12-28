import type { ProviderInteractionMode, RuntimeMode } from "@t3tools/contracts/providerPolicy";

/**
 * The `agy` terminal mode that grants no more than the thread does. Terminal sessions have no mode
 * that asks before every edit, so Supervised threads get none. Full access runs as `auto`, which
 * still asks before destructive commands.
 */
export function agyTerminalMode(policy: {
  readonly runtimeMode: RuntimeMode;
  readonly interactionMode: ProviderInteractionMode;
}): "auto" | "accept-edits" | undefined {
  if (policy.interactionMode !== "default") return undefined;
  switch (policy.runtimeMode) {
    case "full-access":
    case "auto":
      return "auto";
    case "auto-accept-edits":
      return "accept-edits";
    case "approval-required":
      return undefined;
  }
}

export function agyTerminalArgs(input: {
  readonly sessionId: string;
  readonly mode: "auto" | "accept-edits";
  readonly cwd: string;
}): string[] {
  return [
    // Voice needs the language server inside this process.
    "--no-server",
    "--conversation",
    input.sessionId,
    "--mode",
    input.mode,
    // Applies to this session only. The ACP session already works in this folder.
    "--settings",
    JSON.stringify({ trustedWorkspaces: [input.cwd], voice: { fullDuplex: true } }),
  ];
}

export function agyTerminalEnvironment(input: {
  readonly base: NodeJS.ProcessEnv;
  readonly home: string;
  readonly audioAddress: string;
}): NodeJS.ProcessEnv {
  const { GEMINI_HOME: _, ...base } = input.base;
  return {
    ...base,
    HOME: input.home,
    TERM: "xterm-256color",
    ANTIGRAVITY_MIC: input.audioAddress,
  };
}

/** Whether the user already answered agy's terms and data-use screen, which only they may answer. */
export function agyOnboardingComplete(onboardingJson: string): boolean {
  try {
    const parsed: unknown = JSON.parse(onboardingJson);
    return (
      typeof parsed === "object" &&
      parsed !== null &&
      "onboardingComplete" in parsed &&
      parsed.onboardingComplete === true
    );
  } catch {
    return false;
  }
}
