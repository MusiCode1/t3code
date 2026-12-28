import { DICTATED_PROMPT_NOTE, READ_ALOUD_PROMPT_NOTE } from "@t3tools/contracts/voicePromptNotes";

// fork(read-aloud) Providers can replay prompts saved before spoken progress updates.
const LEGACY_READ_ALOUD_PROMPT_NOTE =
  "<read_aloud_mode>The user is listening to this reply via text-to-speech. Use concise, natural prose. Avoid Markdown tables, ASCII diagrams, long code blocks, and raw URLs unless explicitly requested.</read_aloud_mode>\n\n";
const VOICE_PROMPT_NOTES = [
  READ_ALOUD_PROMPT_NOTE,
  LEGACY_READ_ALOUD_PROMPT_NOTE,
  DICTATED_PROMPT_NOTE,
];

// Restarted steers and inline history can put a note inside the prompt.
export function stripVoicePromptNotes(text: string): string {
  return VOICE_PROMPT_NOTES.reduce((rest, note) => rest.replaceAll(note, ""), text);
}

export function startsWithVoiceNote(text: string): boolean {
  return VOICE_PROMPT_NOTES.some((note) => text.startsWith(note));
}
