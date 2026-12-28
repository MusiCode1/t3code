import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";

import { mobilePreferencesAtom } from "../../../state/preferences";

export const primaryButtonAtom = Atom.make((get) => {
  const preferences = get(mobilePreferencesAtom);
  return AsyncResult.isSuccess(preferences) ? (preferences.value.primaryVoiceButton ?? null) : null;
}).pipe(Atom.withLabel("mobile:primary-voice-button"));
