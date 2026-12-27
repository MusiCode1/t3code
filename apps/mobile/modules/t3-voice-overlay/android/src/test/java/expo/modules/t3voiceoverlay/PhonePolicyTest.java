package expo.modules.t3voiceoverlay;

import static expo.modules.t3voiceoverlay.PhonePolicy.Playback.*;

public final class PhonePolicyTest {
  public static void main(String[] args) {
    assert PhonePolicy.playback(0, false, false) == SEND;
    assert PhonePolicy.playback(14999, false, true) == WAIT;
    assert PhonePolicy.playback(14999, false, false) == SEND;
    assert PhonePolicy.playback(15000, false, false) == DROP;
    assert PhonePolicy.playback(100, true, true) == DROP;
    assert PhonePolicy.playback(100, true, false) == DROP;
    assert PhonePolicy.playerRank(false, true, false) > PhonePolicy.playerRank(false, false, false);
    assert PhonePolicy.playerRank(false, false, true) == 0;
    assert PhonePolicy.announce(1, null);
    assert !PhonePolicy.announce(5000, 1L);
    assert PhonePolicy.announce(5001, 1L);
    assert PhonePolicy.phrase(true, "alert", "from {rule}", "Alex").equals("alert");
    assert PhonePolicy.phrase(false, "alert", "from {rule}", null).equals("alert");
    assert PhonePolicy.phrase(false, "alert", "from {rule}", "Alex").equals("from \u2068Alex\u2069");
  }
}
