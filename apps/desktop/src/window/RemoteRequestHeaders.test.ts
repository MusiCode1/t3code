import { assert, describe, it } from "@effect/vitest";

import {
  rewriteMainWindowRequestHeaders,
  type MainWindowRequestHeaderPolicy,
  installMainWindowRemoteRequestHeaderPolicy,
} from "./RemoteRequestHeaders.ts";
import type * as Electron from "electron";
import { vi } from "vite-plus/test";

const packagedPolicy: MainWindowRequestHeaderPolicy = {
  desktopOrigin: "t3code://app",
  mainWebContentsId: 42,
  appVersion: "0.1.18",
  clerkFrontendApiHostname: "clerk.t3.codes",
  isDevelopment: false,
};

describe("RemoteRequestHeaders", () => {
  it.each(["https://remote.example.com/.well-known/t3/environment"])(
    "strips Origin and Sec-Fetch-* on outbound main-window %s requests",
    (url) => {
      const headers = rewriteMainWindowRequestHeaders(packagedPolicy, {
        url,
        webContentsId: 42,
        frame: { parent: null },
        requestHeaders: {
          Origin: "t3code://app",
          "Sec-Fetch-Site": "cross-site",
          "Sec-Fetch-Mode": "cors",
          "Sec-Fetch-Dest": "empty",
          "sec-fetch-user": "?1",
          Authorization: "Bearer secret",
          DPoP: "proof-jwt",
        },
      });

      assert.deepEqual(headers, {
        Authorization: "Bearer secret",
        DPoP: "proof-jwt",
      });
    },
  );

  it("strips lowercase origin headers and allows null frames (WebSocket upgrades and workers)", () => {
    const headers = rewriteMainWindowRequestHeaders(packagedPolicy, {
      url: "wss://remote.example.com/ws",
      webContentsId: 42,
      frame: null,
      requestHeaders: {
        origin: "t3code://app",
        "Sec-Fetch-Site": "cross-site",
        Upgrade: "websocket",
      },
    });

    assert.deepEqual(headers, {
      Upgrade: "websocket",
    });
  });

  it("names T3 Code to Clerk's frontend API and keeps its other headers", () => {
    const originHeaders = { Origin: "t3code://app", "Sec-Fetch-Site": "cross-site" };
    for (const [url, otherHeaders] of [
      ["https://clerk.t3.codes/v1/client", originHeaders],
      ["https://CLERK.T3.CODES./v1/client", originHeaders],
      // Chromium sends no Origin on simple GETs.
      ["https://clerk.t3.codes/v1/environment", {}],
    ] as const) {
      const headers = rewriteMainWindowRequestHeaders(packagedPolicy, {
        url,
        webContentsId: 42,
        frame: { parent: null },
        requestHeaders: {
          ...otherHeaders,
          "User-Agent":
            "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) T3Code/0.1.18 Chrome/146.0.0.0 Electron/44.0.0 Safari/537.36",
        },
      });
      assert.deepEqual(headers, {
        ...otherHeaders,
        "User-Agent": "Mozilla/5.0 (X11; Linux x86_64) Gecko/20100101 T3Code/0.1.18",
      });
    }
  });

  it("never touches sandboxed iframes (Origin: null), subframes, or other webContents", () => {
    assert.isUndefined(
      rewriteMainWindowRequestHeaders(packagedPolicy, {
        url: "https://remote.example.com/api/test",
        webContentsId: 42,
        frame: { parent: null },
        requestHeaders: {
          Origin: "null",
          "Sec-Fetch-Site": "cross-site",
        },
      }),
    );

    assert.isUndefined(
      rewriteMainWindowRequestHeaders(packagedPolicy, {
        url: "https://remote.example.com/api/test",
        webContentsId: 42,
        frame: { parent: {} },
        requestHeaders: {
          Origin: "t3code://app",
          "Sec-Fetch-Site": "cross-site",
        },
      }),
    );

    assert.isUndefined(
      rewriteMainWindowRequestHeaders(packagedPolicy, {
        url: "https://remote.example.com/api/test",
        webContentsId: 99,
        frame: { parent: null },
        requestHeaders: {
          Origin: "t3code://app",
          "Sec-Fetch-Site": "cross-site",
        },
      }),
    );

    assert.isUndefined(
      rewriteMainWindowRequestHeaders(packagedPolicy, {
        url: "https://remote.example.com/api/test",
        webContentsId: undefined,
        frame: null,
        requestHeaders: {
          Origin: "t3code://app",
          "Sec-Fetch-Site": "cross-site",
        },
      }),
    );

    assert.isUndefined(
      rewriteMainWindowRequestHeaders(packagedPolicy, {
        url: "https://remote.example.com/api/test",
        webContentsId: 42,
        frame: { parent: null },
        requestHeaders: {
          "Sec-Fetch-Site": "cross-site",
        },
      }),
    );
  });
});

describe("gateway request headers", () => {
  it("uses one listener, scopes Access to owned requests, and preserves origin stripping", () => {
    const onBeforeSendHeaders = vi.fn();
    const session = { webRequest: { onBeforeSendHeaders } } as unknown as Pick<
      Electron.Session,
      "webRequest"
    >;
    const requestHeaders = vi.fn((url: string, headers: Record<string, string>) =>
      new URL(url).origin === "https://gateway.example"
        ? { ...headers, Cookie: "CF_Authorization=synthetic" }
        : undefined,
    );
    const detach = installMainWindowRemoteRequestHeaderPolicy(session, packagedPolicy, {
      ownsContents: (id) => id === 42 || id === 43,
      requestHeaders,
    });
    assert.lengthOf(onBeforeSendHeaders.mock.calls, 1);
    const listener = onBeforeSendHeaders.mock.calls[0]![1] as (
      details: Partial<Electron.OnBeforeSendHeadersListenerDetails>,
      callback: (response: Electron.BeforeSendResponse) => void,
    ) => void;
    const send = (details: Partial<Electron.OnBeforeSendHeadersListenerDetails> = {}) => {
      const callback = vi.fn();
      listener(
        {
          url: "https://gateway.example/rpc",
          webContentsId: 42,
          resourceType: "xhr",
          initiatorOrigin: packagedPolicy.desktopOrigin,
          requestHeaders: {
            Origin: packagedPolicy.desktopOrigin,
            Authorization: "Bearer synthetic",
          },
          ...details,
        },
        callback,
      );
      return callback.mock.calls[0]?.[0];
    };
    assert.deepEqual(send(), {
      requestHeaders: {
        Authorization: "Bearer synthetic",
        Cookie: "CF_Authorization=synthetic",
      },
    });
    assert.deepEqual(send({ webContentsId: 43 }), {
      requestHeaders: {
        Origin: packagedPolicy.desktopOrigin,
        Authorization: "Bearer synthetic",
        Cookie: "CF_Authorization=synthetic",
      },
    });
    assert.deepEqual(send({ url: "https://other.example/rpc" }), {
      requestHeaders: { Authorization: "Bearer synthetic" },
    });

    requestHeaders.mockClear();
    send({ webContentsId: 99 });
    send({ resourceType: "mainFrame" });
    send({ resourceType: "subFrame" });
    send({ frame: { parent: {} } as Electron.WebFrameMain });
    send({ initiatorOrigin: "https://other.example" });
    assert.lengthOf(requestHeaders.mock.calls, 0);
    detach();
    assert.deepEqual(onBeforeSendHeaders.mock.calls[1], [null]);
  });
});
