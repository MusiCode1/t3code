import type { PreviewAutomationStatusInput } from "@t3tools/contracts";

export const discoversRemoteTabs = (input: typeof PreviewAutomationStatusInput.Type) =>
  input?.discoverRemoteTabs === true;

export const validateRemoteTarget = (input: {
  readonly remoteTabRef?: string | undefined;
  readonly target?: unknown;
}) =>
  input.remoteTabRef === undefined ||
  input.target === undefined ||
  "remoteTabRef cannot be combined with target.";
