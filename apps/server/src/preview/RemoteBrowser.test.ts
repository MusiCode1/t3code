import * as NodeEvents from "node:events";
import type { Browser, Page } from "playwright-core";
import { describe, expect, it, vi } from "vite-plus/test";
import { RemoteBrowser } from "./RemoteBrowser.ts";

const origin = "https://preview.example";

function fixture(origins = [origin]) {
  const page = (url: string, title: string) => ({
    url: () => url,
    title: async () => title,
    isClosed: () => false,
    close: vi.fn(),
  });
  const shared = page(origin + "/form", "Unsaved form");
  const other = page("https://private.example", "Private");
  const created = page("about:blank", "");
  const pages = [shared, other];
  const browser = Object.assign(new NodeEvents.EventEmitter(), {
    close: vi.fn(),
    isConnected: () => true,
    newBrowserCDPSession: async () => ({
      send: async () => ({ defaultBrowserContextId: "regular" }),
      detach: async () => {},
    }),
    contexts: () => [
      {
        browser: () => browser,
        newCDPSession: async () => ({
          send: async () => ({ targetInfo: { browserContextId: "regular" } }),
          detach: async () => {},
        }),
        pages: () => pages,
        newPage: async () => {
          pages.push(created);
          return created;
        },
      },
    ],
  });
  const connect = vi.fn(async () => browser as unknown as Browser);
  return {
    remote: new RemoteBrowser(connect, new Set(origins)),
    shared,
    created,
    browser,
    connect,
  };
}

describe("RemoteBrowser", () => {
  it("discovers web pages with wildcard and rechecks the protocol before attachment", async () => {
    const { remote, shared } = fixture(["*"]);
    const entries = await remote.list("a");
    expect(entries.map((entry) => entry.title)).toEqual(["Unsaved form", "Private"]);
    shared.url = () => "file:///test";
    await expect(remote.acquire("a", entries[0]!.ref)).rejects.toThrow("no longer available");
    expect(await fixture([]).remote.list("a")).toEqual([]);
  });

  it("only lists opted-in origins and scopes each handle to its discovering thread", async () => {
    const { remote, shared, connect } = fixture();
    const [a, b] = await Promise.all([remote.list("a"), remote.list("b")]);
    expect(connect).toHaveBeenCalledTimes(1);
    expect(a.map((entry) => entry.title)).toEqual(["Unsaved form"]);
    expect(a[0]!.ref).not.toBe(b[0]!.ref);
    await expect(remote.acquire("b", a[0]!.ref)).rejects.toThrow("no longer available");
    const results = await Promise.allSettled([
      remote.acquire("a", a[0]!.ref),
      remote.acquire("b", b[0]!.ref),
    ]);
    expect(results.map((result) => result.status)).toEqual(["fulfilled", "rejected"]);
    expect(await remote.list("b")).toEqual([]);
    remote.release(shared as unknown as Page);
    expect((await remote.list("a"))[0]!.ref).not.toBe(a[0]!.ref);
    expect(shared.close).not.toHaveBeenCalled();
  });

  it("keeps owned pages out of discovery and reconnects only for a new request", async () => {
    const { remote, created, shared, browser, connect } = fixture();
    expect(await remote.acquire("a")).toBe(created);
    created.url = () => origin;
    expect((await remote.list("b")).map((page) => page.title)).toEqual(["Unsaved form"]);
    browser.emit("disconnected");
    expect(connect).toHaveBeenCalledTimes(1);
    await remote.list("b");
    expect(connect).toHaveBeenCalledTimes(2);
    await remote.close();
    expect(browser.close).toHaveBeenCalledOnce();
    expect(shared.close).not.toHaveBeenCalled();
    await expect(remote.list("b")).rejects.toThrow("closed");
  });

  it("rejects a discovered tab that navigated away before attachment", async () => {
    const { remote, shared } = fixture();
    const [listed] = await remote.list("a");
    shared.url = () => "https://private.example/login";
    await expect(remote.acquire("a", listed!.ref)).rejects.toThrow("no longer available");
    expect(await remote.list("a")).toEqual([]);
  });

  it("redacts connection errors and permits a retry", async () => {
    const { remote, connect } = fixture();
    connect.mockRejectedValueOnce(new Error("wss://private.invalid/?key=secret"));
    await expect(remote.list("a")).rejects.toThrow(/^Remote Chrome is unavailable/);
    expect(await remote.list("a")).toHaveLength(1);
  });
});
