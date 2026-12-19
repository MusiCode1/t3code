import { handoffPath, secureOrigin } from "@t3tools/gateway-auth-core/core";
import { BrowserWindow, session } from "electron";
import type * as Electron from "electron";
import { installClientCertificateSelection } from "./clientCertificate.ts";

export async function openSignInWindow(
  parent: Electron.BrowserWindow,
  url: string,
  origin: string,
  signal: AbortSignal,
): Promise<string | null> {
  const browserSession = session.fromPartition("t3-gateway-auth-sign-in");
  await browserSession.clearData();
  if (signal.aborted || parent.isDestroyed()) return null;

  const browser = new BrowserWindow({
    parent,
    title: new URL(origin).host,
    width: 640,
    height: 780,
    webPreferences: {
      session: browserSession,
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      webviewTag: false,
    },
  });
  const contents = browser.webContents;
  const contentsId = contents.id;
  installClientCertificateSelection(contents, undefined, Date.now);
  const denyDownload = (event: Electron.Event) => event.preventDefault();
  browserSession.on("will-download", denyDownload);
  browserSession.setPermissionCheckHandler(() => false);
  browserSession.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
  contents.setWindowOpenHandler(() => ({ action: "deny" }));
  contents.on("page-title-updated", (event) => event.preventDefault());
  contents.on("did-navigate", (_event, currentUrl) => {
    const currentHost = URL.parse(currentUrl)?.host;
    if (currentHost) browser.setTitle(currentHost);
  });

  const guardNavigation = (event: Electron.Event<{ url: string }>) => {
    if (secureOrigin(event.url) === null || !event.url.startsWith("https:")) event.preventDefault();
  };
  contents.on("will-frame-navigate", guardNavigation);
  contents.on("will-redirect", guardNavigation);

  try {
    return await new Promise<string | null>((resolve) => {
      const cancel = () => resolve(null);
      signal.addEventListener("abort", cancel, { once: true });
      browser.once("closed", cancel);
      browserSession.webRequest.onHeadersReceived(
        { urls: ["https://*/*"] },
        (details, callback) => {
          const responseUrl = URL.parse(details.url);
          if (
            details.webContentsId !== contentsId ||
            details.resourceType !== "mainFrame" ||
            responseUrl?.origin !== origin ||
            responseUrl.pathname !== handoffPath ||
            details.method !== "POST" ||
            details.statusCode !== 303
          ) {
            callback({});
            return;
          }

          const location = Object.entries(details.responseHeaders ?? {})
            .filter(([name]) => name.toLowerCase() === "location")
            .flatMap(([, values]) => values);
          callback({ cancel: true });
          resolve(location.length === 1 ? (location[0] ?? null) : null);
        },
      );
      void browser.loadURL(url).catch(() => resolve(null));
    });
  } finally {
    browserSession.webRequest.onHeadersReceived(null);
    browserSession.removeListener("will-download", denyDownload);
    if (!browser.isDestroyed()) browser.destroy();
    await browserSession.clearData();
  }
}
