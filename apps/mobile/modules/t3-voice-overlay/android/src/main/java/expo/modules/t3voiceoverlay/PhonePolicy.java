package expo.modules.t3voiceoverlay;

final class PhonePolicy {
  private PhonePolicy() {}

  static final class Replies<H, D> {
    final java.util.Map<String, H> handles = new java.util.HashMap<>();
    private D draft;

    void reset() {
      handles.clear();
      draft = null;
    }

    H prepare(String handle) {
      draft = null;
      return handles.remove(handle);
    }

    void stage(D value) { draft = value; }
    D peek() { return draft; }

    D takeForSend() {
      handles.clear();
      return consume();
    }

    D consume() {
      D value = draft;
      draft = null;
      return value;
    }
  }

  enum Playback { SEND, WAIT, DROP }

  static Playback playback(long age, boolean blocked, boolean speaking) {
    if (blocked || age >= 15_000) return Playback.DROP;
    return speaking ? Playback.WAIT : Playback.SEND;
  }

  static int playerRank(boolean playing, boolean music, boolean video) {
    if (playing) return music ? 4 : 3;
    if (video) return 0;
    return music ? 2 : 1;
  }

  static boolean announce(long now, Long last) {
    return last == null || now - last >= 5_000;
  }

  static String phrase(boolean locked, String generic, String template, String label) {
    if (locked || label == null || label.trim().isEmpty()) return generic;
    String clean = label.replaceAll("[\\p{Cc}\\p{Cf}]", "").trim();
    return clean.isEmpty() ? generic : template.replace("{rule}", "\u2068" + clean + "\u2069");
  }
}
