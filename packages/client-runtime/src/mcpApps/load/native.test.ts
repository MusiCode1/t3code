import { describe, expect, it, vi } from "vite-plus/test";
import { MCP_APP_INITIALIZE_TIMEOUT_MS } from "./core.ts";
import { bindNativeMcpAppLoad } from "./native.ts";

function attachReplay() {
  const receive = vi.fn();
  const dispose = vi.fn();
  const onStop = vi.fn();
  const enableRelayActions = vi.fn();
  const bridge = bindNativeMcpAppLoad({
    secret: "document",
    readOnly: true,
    host: {
      receive,
      dispose,
      setToolCall() {},
      updateHostContext() {},
      async teardown() {},
    },
    enableRelayActions,
    setUserActive() {},
    onStop,
  });
  return {
    bridge,
    receive,
    dispose,
    onStop,
    enableRelayActions,
    post(message: unknown, actions = false, secret = "document") {
      bridge.receive(JSON.stringify({ secret, message, actions }));
    },
  };
}

describe("native MCP app load", () => {
  it("requires initialization and the relay action gate, and ignores a replaced document", () => {
    const app = attachReplay();
    try {
      const request = { id: 1, method: "tools/call" };
      app.post(request, true, "previous-document");
      app.post({ t3: "linked" });
      expect(app.bridge.enableActions()).toBe(false);
      app.post(request, true);
      app.bridge.initialized();
      expect(app.bridge.enableActions()).toBe(true);
      app.post(request);
      app.post(request, true);
      app.post({ t3: "navigated" });
      app.post(request, true);
      expect(app.enableRelayActions).toHaveBeenCalledOnce();
      expect(app.receive.mock.calls).toEqual([
        [request, false],
        [request, false],
        [request, true],
      ]);
      expect(app.dispose).toHaveBeenCalledOnce();
      expect(app.onStop).toHaveBeenCalledExactlyOnceWith("navigated");
    } finally {
      app.bridge.dispose();
    }
  });

  it("stops a linked relay that never initializes and ignores load events after shutdown", () => {
    vi.useFakeTimers();
    const app = attachReplay();
    try {
      app.bridge.shellLoaded();
      app.post({ t3: "linked" });
      vi.advanceTimersByTime(MCP_APP_INITIALIZE_TIMEOUT_MS);
      app.bridge.shellLoaded();
      app.bridge.initialized();
      app.bridge.stop("load");
      expect(app.onStop).toHaveBeenCalledExactlyOnceWith("initialize-timeout");
      expect(app.dispose).toHaveBeenCalledOnce();
      expect(app.bridge.enableActions()).toBe(false);
    } finally {
      app.bridge.dispose();
      vi.useRealTimers();
    }
  });
});
