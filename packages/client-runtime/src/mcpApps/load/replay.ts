// Timeline virtualization can remount a card while its stored result is still being
// replayed. Keep one revision per explicitly retried card for this client session.
const replayedRevisions = new Map<string, string>();

export function mcpAppReplayRevision(scope: string): string | undefined {
  return replayedRevisions.get(scope);
}

export function rememberMcpAppReplay(scope: string, revision: string): string {
  const saved = replayedRevisions.get(scope);
  if (saved !== undefined) return saved;
  replayedRevisions.set(scope, revision);
  return revision;
}
