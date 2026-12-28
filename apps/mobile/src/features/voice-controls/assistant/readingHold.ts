import type { ScopedThreadRef } from "@t3tools/contracts/environment";

import { activeGlobalReadAloud } from "../../read-aloud/globalReadAloud";
import { readAloudController } from "../../read-aloud/playback";
import { sameAssistantTarget } from "./assistantTarget";

type Reader = NonNullable<ReturnType<typeof activeGlobalReadAloud.getSnapshot>>;

let hold: { readonly id: number; readonly reader: Reader; readonly held: Promise<boolean> } | null =
  null;

/**
 * Android records an assistant take before any conversation owns it. Without this hold, a reply
 * arriving meanwhile is spoken into the open microphone.
 */
export const readingHold = {
  begin(id: number) {
    const reader = activeGlobalReadAloud.getSnapshot();
    if (!reader) return;
    if (reader.readingMessage()) readAloudController.stop();
    reader.session.stopCurrent();
    // The reader resumes itself in a microtask after a manual message stops.
    const held = Promise.resolve().then(() => reader.session.suspendForRecording());
    hold = { id, reader, held };
  },
  owns: (id: number | undefined, ref: ScopedThreadRef) =>
    hold !== null && hold.id === id && sameAssistantTarget(hold.reader.ref, ref),
  /** Passes the hold to the recording that sends the take, which then resumes the reader. */
  adopt(id: number | undefined, ref: ScopedThreadRef) {
    if (!hold || !readingHold.owns(id, ref)) return Promise.resolve(false);
    const { held } = hold;
    hold = null;
    return held;
  },
  end(id: number) {
    if (hold?.id !== id) return;
    const { reader, held } = hold;
    hold = null;
    void held.then((suspended) => (suspended ? reader.session.resumeAfterRecording() : undefined));
  },
};
