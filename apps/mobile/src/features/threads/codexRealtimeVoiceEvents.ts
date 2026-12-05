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

const maxTextLength = 8_000;
const maxFrameLength = 64_000;
const maxCaptions = 40;

function record(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null
    ? (value as Record<string, unknown>)
    : undefined;
}

export function parseVoiceCaption(data: unknown): CaptionEvent | undefined {
  if (typeof data !== "string" || data.length > maxFrameLength) return;
  let event: Record<string, unknown> | undefined;
  try {
    event = record(JSON.parse(data));
  } catch {
    return;
  }

  switch (event?.type) {
    case "input_transcript.added":
    case "output_transcript.added": {
      const item = record(event.item);
      if (typeof item?.text !== "string" || item.text.length === 0) return;
      return {
        role: event.type === "input_transcript.added" ? "user" : "assistant",
        text: item.text.slice(-maxTextLength),
        final: false,
      };
    }
    case "turn.done": {
      const turn = record(event.turn);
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
