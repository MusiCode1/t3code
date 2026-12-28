// fork(gateway-auth): Scope certificates to configured gateway origins and the owning window.
import { desktopClientCertificatePolicy } from "@t3tools/gateway-auth-electron/client-certificate";
import { accessRequestHeaders } from "@t3tools/gateway-auth-electron/access";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import type * as Electron from "electron";

import * as ElectronApp from "../electron/ElectronApp.ts";
import { makeGatewayAccessStorage } from "./gatewayAccessStorage.ts";
import {
  installMainWindowRemoteRequestHeaderPolicy,
  type MainWindowRequestHeaderPolicy,
} from "./RemoteRequestHeaders.ts";

export const makeGatewayWindowWiring = Effect.fn("desktop.gatewayWindow.makeWiring")(function* (
  environment: { readonly stateDir: string; readonly platform: NodeJS.Platform },
  getOwner: () => Electron.BrowserWindow | null,
) {
  const electronApp = yield* ElectronApp.ElectronApp;
  const certificatePolicy = desktopClientCertificatePolicy();
  const clock = yield* Clock.Clock;
  yield* electronApp.on(
    "select-client-certificate",
    certificatePolicy.listener(
      () => clock.currentTimeMillisUnsafe(),
      (contents) => {
        const owner = getOwner();
        return owner?.isDestroyed() === false && owner.webContents === contents;
      },
    ),
  );
  const prepareStorage = yield* makeGatewayAccessStorage(
    environment.stateDir,
    environment.platform,
  );
  return {
    prepareStorage,
    attach(
      window: Electron.BrowserWindow,
      threadPopouts: ReadonlyMap<string, Electron.BrowserWindow>,
      policy: MainWindowRequestHeaderPolicy,
    ) {
      const detachCertificateWarmup = certificatePolicy.installWebSocketWarmup(
        window.webContents.session,
        window.webContents,
        policy.desktopOrigin,
      );
      const detachRemoteRequestHeaders = installMainWindowRemoteRequestHeaderPolicy(
        window.webContents.session,
        policy,
        {
          ownsContents: (id) =>
            id === window.webContents.id ||
            threadPopouts
              .values()
              .some((popout) => !popout.isDestroyed() && popout.webContents.id === id),
          requestHeaders: accessRequestHeaders,
        },
      );
      return () => {
        detachCertificateWarmup();
        detachRemoteRequestHeaders();
      };
    },
  };
});
