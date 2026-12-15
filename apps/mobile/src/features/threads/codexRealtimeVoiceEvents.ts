type VoiceSpeaker = "user" | "assistant";

export interface VoiceCaption {
  readonly id: string;
  readonly role: VoiceSpeaker;
  readonly text: string;
  readonly final: boolean;
}

interface CaptionEvent {
  readonly id?: string;
  readonly role: VoiceSpeaker;
  readonly text: string;
  readonly final: boolean;
}

const observedEventTypes = new Set([
  "input_transcript.added",
  "output_transcript.added",
  "turn.created",
  "turn.delta",
  "turn.done",
  "input_audio_buffer.speech_started",
  "input_audio_buffer.speech_stopped",
]);

const maxEventTypeLength = 96;
const maxTextLength = 8_000;
const maxFrameLength = 64_000;
const maxCaptions = 40;

function record(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null
    ? (value as Record<string, unknown>)
    : undefined;
}

export function parseVoiceCaption(
  data: unknown,
  observeShape?: (shape: string) => void,
): CaptionEvent | undefined {
  if (typeof data !== "string" || data.length > maxFrameLength) return;
  let event: Record<string, unknown> | undefined;
  try {
    event = record(JSON.parse(data));
  } catch {
    return;
  }

  if (event === undefined) return;
  const item = record(event.item);
  const turn = record(event.turn);
  if (observeShape !== undefined) {
    const frameType = typeof event.type === "string" ? event.type : "";
    const type = observedEventTypes.has(frameType) ? frameType : "other";
    const rawType =
      type === "other"
        ? frameType
            .slice(0, maxEventTypeLength)
            .toLowerCase()
            .replace(/[^a-z0-9._/-]/g, "")
        : "";
    const role = turn?.role === "user" || turn?.role === "assistant" ? turn.role : "none";
    observeShape(
      JSON.stringify({
        type,
        ...(rawType === "" ? {} : { rawType }),
        role,
        itemText: typeof item?.text === "string",
        turnTranscript: typeof turn?.transcript === "string",
        turnId: typeof turn?.id === "string",
        delta: event.delta !== undefined,
      }),
    );
  }

  switch (event.type) {
    case "input_transcript.added":
    case "output_transcript.added": {
      if (typeof item?.text !== "string" || item.text.length === 0) return;
      return {
        role: event.type === "input_transcript.added" ? "user" : "assistant",
        text: item.text.slice(-maxTextLength),
        final: false,
      };
    }
    case "turn.done": {
      if (turn?.role !== "user" && turn?.role !== "assistant") return;
      if (typeof turn.transcript !== "string" || turn.transcript.trim().length === 0) return;
      return {
        ...(typeof turn.id === "string" && turn.id.length <= 256 ? { id: turn.id } : {}),
        role: turn.role,
        text: turn.transcript.trim().slice(-maxTextLength),
        final: true,
      };
    }
  }
}

export function updateVoiceCaptions(
  captions: ReadonlyArray<VoiceCaption>,
  event: CaptionEvent,
  sequence: number,
): ReadonlyArray<VoiceCaption> {
  const finalId = event.id === undefined ? undefined : `turn:${event.role}:${event.id}`;
  if (finalId !== undefined && captions.some((caption) => caption.id === finalId)) return captions;
  const index = captions.findIndex((caption) => !caption.final && caption.role === event.role);
  const previous = captions[index];
  const next = {
    id: finalId ?? previous?.id ?? `caption:${sequence}`,
    role: event.role,
    text: event.final ? event.text : ((previous?.text ?? "") + event.text).slice(-maxTextLength),
    final: event.final,
  };
  if (previous === undefined) return [...captions, next].slice(-maxCaptions);
  return captions.map((caption, position) => (position === index ? next : caption));
}
