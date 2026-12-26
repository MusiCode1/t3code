const MAX_RECORDS = 512;
const MAX_BYTES = 131_072;
const END_BYTES = 512;
const MAX_MS = 180_000;
const MAX_NUMBER = 2_147_483_647;
const ids = ["ref", "generation", "owner", "run", "item"] as const;
const numbers = [
  "boundary",
  "cursor",
  "sequence",
  "createdSequence",
  "textLength",
  "segmentCount",
  "entryCount",
  "revision",
] as const;
const booleans = [
  "synchronized",
  "available",
  "firstSeen",
  "local",
  "streaming",
  "omitted",
  "prefixMatches",
  "completed",
  "processorCalled",
  "ownership",
  "canRequest",
  "window",
  "configured",
  "matches",
  "requested",
  "current",
] as const;
const enums = {
  command: ["app", "key", "controller", "notification"],
  focus: ["granted", "denied", "lost", "gap", "released", "interrupted"],
  transition: ["auto", "ended", "selected", "waiting"],
  state: ["off", "starting", "pending", "active", "unavailable", "error"],
  source: ["live", "catch-up", "socket-snapshot", "http-snapshot", "page"],
  factType: ["run.created", "run.updated", "turn-item.updated"],
  provenanceKind: ["fresh", "continuation", "restore", "import", "background", "unknown"],
  phase: ["partial_answer", "final_answer", "commentary", "unknown"],
  delivery: ["async", "sync", "unknown"],
  status: ["pending", "running", "completed", "cancelled", "interrupted", "failed", "unknown"],
  result: ["start", "success", "failure", "cancelled", "segments", "cancel-item"],
  rejectionReason: [
    "configuration",
    "identity",
    "scope",
    "capability",
    "reconnecting",
    "connection",
    "marker",
    "text",
    "subscription",
    "none",
    "closed",
    "ref",
    "owner",
    "cursor",
    "thread",
    "boundary",
    "synchronization",
    "availability",
    "access",
    "cancelled",
    "processed",
    "run",
    "created",
    "before-boundary",
    "before-run",
    "provenance",
    "type",
    "body",
    "commentary",
    "async",
    "phase",
    "first-seen",
    "local",
    "source",
    "run-changed",
    "prefix",
    "generation",
    "duplicate",
    "capacity",
    "window",
  ],
} as const;
const events = [
  "capture-start",
  "generation",
  "state",
  "boundary",
  "progress",
  "application",
  "run",
  "item",
  "candidate",
  "processor",
  "segment-output",
  "output",
  "playback-accepted",
  "queue-window",
  "queue-run",
  "configuration",
  "failure",
  "synthesize-entered",
  "can-request",
  "native-intent",
  "first-audio-byte",
  "native-playing",
  "navigation",
  "native-transition",
  "audio-focus",
  "audio-stream-complete",
  "app-intent",
] as const;
const endReasons = [
  "closed",
  "startup-failed",
  "deadline",
  "records",
  "bytes",
  "writer-failed",
] as const;
type EndReason = (typeof endReasons)[number];
type Event = (typeof events)[number];
type Fields = Partial<
  Record<
    | (typeof ids)[number]
    | (typeof numbers)[number]
    | (typeof booleans)[number]
    | keyof typeof enums,
    unknown
  >
>;
export type ReadAloudCapture = {
  record(event: Event, fields?: Fields): void;
  bind(generation: string): void;
  end(reason: EndReason): void;
  readonly retainedIds: number;
};
export type ReadAloudDiagnostic = { begin(ref: object): ReadAloudCapture | undefined };

let used = false;

function nativeWriter() {
  const hook = (
    globalThis as typeof globalThis & {
      nativeLoggingHook?: (message: string, level: number) => void;
    }
  ).nativeLoggingHook;
  return typeof hook === "function" ? (line: string) => hook(line, 1) : undefined;
}

const bounded = (value: number) => Math.max(-1, Math.min(MAX_NUMBER, Math.floor(value)));

export function createReadAloudDiagnostic(
  flag: string | undefined,
  writer?: (line: string) => void,
): ReadAloudDiagnostic | undefined {
  if (flag !== "1") return;
  return {
    begin(ref) {
      if (used) return;
      used = true;
      const sink = writer ?? nativeWriter();
      if (!sink) return;
      return capture(ref, sink);
    },
  };
}

function capture(ref: object, sink: (line: string) => void): ReadAloudCapture {
  const maps = ids.map(() => new Map<unknown, number>());
  const started = Date.now();
  let closed = false;
  let bound = false;
  let records = 0;
  let bytes = 0;
  let dropped = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const elapsed = () => bounded(Date.now() - started);
  // Every key, enum and JSON primitive below is ASCII; length is exact UTF-8 bytes,
  // including the native hook's RA_DIAG delimiter and the newline passed to it.
  const encode = (data: Record<string, string | number | boolean>) =>
    `RA_DIAG ${JSON.stringify(data)}\n`;
  const write = (line: string) => {
    try {
      sink(line);
      return true;
    } catch {
      return false;
    }
  };
  const end = (reason: EndReason) => {
    if (closed) return;
    closed = true;
    const safeReason = endReasons.includes(reason) ? reason : "closed";
    clearTimeout(timer);
    timer = undefined;
    for (const map of maps) map.clear();
    // At most 123 ASCII bytes even with the longest reason and saturated counters.
    // The reserved 512 bytes and final record slot are unavailable to normal events.
    write(
      encode({ event: "end", elapsedMs: elapsed(), reason: safeReason, dropped, records, bytes }),
    );
  };
  const record: ReadAloudCapture["record"] = (event, fields = {}) => {
    if (closed) return;
    if (Date.now() - started >= MAX_MS) {
      dropped = Math.min(MAX_NUMBER, dropped + 1);
      end("deadline");
      return;
    }
    if (!events.includes(event)) return;
    const data: Record<string, string | number | boolean> = { event, elapsedMs: elapsed() };
    const pending: Array<{ map: Map<unknown, number>; key: unknown; ordinal: number }> = [];
    for (const [index, field] of ids.entries()) {
      const value = fields[field];
      if (typeof value !== "string" && (typeof value !== "object" || value === null)) continue;
      const map = maps[index]!;
      const ordinal = map.get(value) ?? map.size + 1;
      data[field] = ordinal;
      if (!map.has(value)) pending.push({ map, key: value, ordinal });
    }
    for (const field of numbers) {
      const value = fields[field];
      if (typeof value === "number" && Number.isFinite(value)) data[field] = bounded(value);
    }
    for (const field of booleans) {
      const value = fields[field];
      if (typeof value === "boolean") data[field] = value;
    }
    for (const field of Object.keys(enums) as Array<keyof typeof enums>) {
      const value = fields[field];
      const allowed: readonly string[] = enums[field];
      if (typeof value === "string" && allowed.includes(value)) data[field] = value;
    }
    const line = encode(data);
    if (records >= MAX_RECORDS - 1 || bytes + line.length > MAX_BYTES - END_BYTES) {
      dropped = Math.min(MAX_NUMBER, dropped + 1);
      end(records >= MAX_RECORDS - 1 ? "records" : "bytes");
      return;
    }
    for (const entry of pending) entry.map.set(entry.key, entry.ordinal);
    records++;
    bytes += line.length;
    if (!write(line)) end("writer-failed");
  };
  const result: ReadAloudCapture = {
    record,
    bind(generation) {
      if (closed || bound) return;
      bound = true;
      record("generation", { generation });
    },
    end,
    get retainedIds() {
      return maps.reduce((sum, map) => sum + map.size, 0);
    },
  };
  timer = setTimeout(() => end("deadline"), MAX_MS);
  record("capture-start", { ref });
  return result;
}
