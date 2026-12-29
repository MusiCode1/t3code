const COMMAND = "/voice live";
const MAX_OUTPUT_CHARS = 32_768;

/**
 * Types `/voice live` into agy's terminal. Enter is sent only after agy echoed the command: on a
 * permission prompt there is no echo, and Enter would approve it.
 */
export interface VoiceCommand {
  readonly phase: "starting" | "typed" | "entered" | "waiting";
  readonly output: string;
}

export interface VoiceCommandStep {
  readonly command: VoiceCommand;
  readonly write?: string;
}

export const newVoiceCommand: VoiceCommand = { phase: "starting", output: "" };

const typeCommand: VoiceCommandStep = { command: { phase: "typed", output: "" }, write: COMMAND };

// Strip OSC payloads (including unfinished titles) before checking the visible command echo.
function terminalText(output: string) {
  return output
    .replace(/(?:\u001b\]|\u009d)[\s\S]*?(?:\u0007|\u001b\\|\u009c|$)/g, "")
    .replace(/(?:\u001b\[|\u009b)[0-?]*[ -/]*[@-~]|\u001b[ -/]*[@-Z\\-_]/g, "");
}

export function readTerminal(command: VoiceCommand, data: string): VoiceCommandStep {
  const output = (command.output + data).slice(-MAX_OUTPUT_CHARS);
  const text = terminalText(output);
  if (command.phase === "starting" && text.includes("for shortcuts")) return typeCommand;
  // The completion menu can redraw between the two words.
  if (command.phase === "typed" && /\/voice[\s\S]*live/.test(text)) {
    return { command: { phase: "entered", output: "" }, write: "\r" };
  }
  // agy is still loading; call `retryVoiceCommand` after a pause.
  if (command.phase === "entered" && text.includes("available in this session")) {
    return { command: { phase: "waiting", output: "" } };
  }
  return { command: { ...command, output } };
}

export const retryVoiceCommand = (command: VoiceCommand): VoiceCommandStep =>
  command.phase === "waiting" ? typeCommand : { command };
