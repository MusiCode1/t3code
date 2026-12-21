import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { sameAssistantTarget, selectAssistantTarget } from "./assistantTarget";

const threadId = ThreadId.make("same-thread-id");
const first = { environmentId: EnvironmentId.make("first"), threadId, title: "Conversation" };
const second = { environmentId: EnvironmentId.make("second"), threadId, title: "Conversation" };

describe("Android assistant target", () => {
  it("uses the complete scoped reference even when titles and thread IDs collide", () => {
    expect(selectAssistantTarget([first, second], second)).toEqual(second);
    expect(sameAssistantTarget(first, second)).toBe(false);
  });

  it("requires a fresh choice when the pin is absent from the authorized targets", () => {
    expect(selectAssistantTarget([first], second)).toBeUndefined();
    expect(selectAssistantTarget([first], null)).toBeUndefined();
  });
});
