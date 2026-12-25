const COMMAND = "/voice live";
const MAX_OUTPUT_CHARS = 32_768;

const CONTROL_SEQUENCE = /\u001b(?:\][^\u0007\u001b]*(?:\u0007|\u001b\\)|\[[0-?]*[ -/]*[@-~]|.)/g;

export type VoiceCommandStep =
  | { readonly write: string }
  /** agy is still loading; call `retry` after a pause. */
  | "wait";

/**
 * Types `/voice live` into agy's terminal. Enter is sent only after agy echoed the command: on a
 * permission prompt there is no echo, and Enter would approve it.
 */
export function makeVoiceCommand() {
  let output = "";
  let state: "starting" | "typed" | "entered" | "waiting" = "starting";
  const type = (): VoiceCommandStep => {
    state = "typed";
    output = "";
    return { write: COMMAND };
  };
  return {
    read: (data: string): VoiceCommandStep | undefined => {
      output = (output + data).slice(-MAX_OUTPUT_CHARS);
      const text = output.replace(CONTROL_SEQUENCE, "");
      if (state === "starting" && text.includes("for shortcuts")) return type();
      // The completion menu can redraw between the two words.
      if (state === "typed" && /\/voice[\s\S]*live/.test(text)) {
        state = "entered";
        output = "";
        return { write: "\r" };
      }
      if (state === "entered" && text.includes("available in this session")) {
        state = "waiting";
        return "wait";
      }
      return undefined;
    },
    retry: (): VoiceCommandStep | undefined => (state === "waiting" ? type() : undefined),
  };
}
