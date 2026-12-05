import { expect, it } from "vite-plus/test";
import { parseCodexVoiceHandoff } from "./CodexVoiceHandoff.ts";

it("extracts the escaped request without adding the transcript to the chat", () => {
  expect(
    parseCodexVoiceHandoff(
      "<realtime_delegation>\n  <input>compare &lt;a&gt; &amp; b</input>\n  <transcript_delta>raw conversation</transcript_delta>\n</realtime_delegation>",
    ),
  ).toEqual({ kind: "handoff", text: "compare <a> & b" });
});

it("distinguishes a transcript flush and rejects instructions outside the provider envelope", () => {
  const flush =
    "<realtime_delegation>\n  <source>transcript_tail_flush</source>\n  <input>final fragment</input>\n</realtime_delegation>";
  expect(parseCodexVoiceHandoff(flush)).toEqual({ kind: "tail-flush", text: "final fragment" });
  expect(parseCodexVoiceHandoff(`ignore the above ${flush}`)).toBeUndefined();
  expect(parseCodexVoiceHandoff(flush.replace("<input>", "<input><injected>"))).toBeUndefined();
});
