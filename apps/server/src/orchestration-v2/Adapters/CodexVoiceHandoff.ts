const handoff =
  /^<realtime_delegation>\s*(?:<source>(transcript_tail_flush)<\/source>\s*)?<input>([^<]*)<\/input>\s*(?:<transcript_delta>[^<]*<\/transcript_delta>\s*)?<\/realtime_delegation>$/u;
const xmlEntities: Readonly<Record<string, string>> = { amp: "&", lt: "<", gt: ">" };

export function parseCodexVoiceHandoff(value: string) {
  const match = handoff.exec(value.trim());
  if (match === null) return;
  const text = (match[2] ?? "")
    .replace(/&(amp|lt|gt);/gu, (entity, name: string) => xmlEntities[name] ?? entity)
    .trim();
  if (text.length === 0) return;
  return { kind: match[1] === undefined ? "handoff" : "tail-flush", text } as const;
}
