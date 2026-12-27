package expo.modules.t3voiceoverlay;

import static expo.modules.t3voiceoverlay.PhonePolicy.Playback.*;

public final class PhonePolicyTest {
  public static void main(String[] args) {
    PhonePolicy.Replies<Integer, Integer> replies = new PhonePolicy.Replies<>();
    replies.handles.put("first", 1);
    replies.handles.put("second", 2);
    assert replies.prepare("first") == 1;
    assert replies.prepare("first") == null;
    replies.stage(3);
    replies.reset();
    assert replies.consume() == null;
    assert replies.prepare("second") == null;
    replies.stage(4);
    replies.handles.put("unused", 6);
    assert replies.takeForSend() == 4;
    assert replies.prepare("unused") == null;
    replies.handles.put("without-draft", 7);
    assert replies.takeForSend() == null;
    assert replies.prepare("without-draft") == null;
    assert replies.consume() == null;
    replies.stage(5);
    assert replies.prepare("expired") == null;
    assert replies.consume() == null;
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
