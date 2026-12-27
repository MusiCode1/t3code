package expo.modules.t3voiceoverlay;

/** When the sentence after a word is over. Values in, decision out: it is told how sure the speech network is, step by step. */
final class Sentence {
    enum State { GOING, DONE, NOTHING_SAID }

    static final int STEP_MS = 30, NOTHING_MS = 6000, MAX_MS = 75000;
    /** At first the network still hears the word itself, and for a little longer the sound of the detection. */
    private static final int WORD_MS = 0, TONE_MS = 240, ENOUGH_MS = 150;
    private static final double SPEECH = 0.5, SPEECH_OVER_TONE = 0.9;

    private final int quietMs;
    Sentence(int quietMs) { this.quietMs = quietMs; }
    private int ms, spoken, lastSpeech;

    State next(double sure) {
        ms += STEP_MS;
        if (sure >= (ms <= TONE_MS ? SPEECH_OVER_TONE : SPEECH)) {
            if (ms > WORD_MS) spoken += STEP_MS;
            lastSpeech = ms;
        }
        if (spoken < ENOUGH_MS) return ms >= NOTHING_MS ? State.NOTHING_SAID : State.GOING;
        return ms - lastSpeech >= quietMs || ms >= MAX_MS ? State.DONE : State.GOING;
    }

    /** Where to cut, from the detection on. The network itself goes on for about half a second after speech. */
    int endMs() { return Math.min(ms, lastSpeech + 100); }
}
