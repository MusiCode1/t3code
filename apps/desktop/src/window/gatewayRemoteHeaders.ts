import type * as Electron from "electron";

export interface GatewayRemoteHeaderPolicy {
  readonly ownsContents: (id: number) => boolean;
  readonly requestHeaders: (
    url: string,
    headers: Record<string, string>,
  ) => Record<string, string> | undefined;
}

export function makeGatewayRemoteHeaderResolver(
  gateway: GatewayRemoteHeaderPolicy | undefined,
  desktopOrigin: string,
  isSubframe: (details: Electron.OnBeforeSendHeadersListenerDetails) => boolean,
) {
  return (
    details: Electron.OnBeforeSendHeadersListenerDetails,
    originHeaders: Record<string, string> | undefined,
  ) =>
    gateway !== undefined &&
    details.webContentsId !== undefined &&
    gateway.ownsContents(details.webContentsId) &&
    details.resourceType !== "mainFrame" &&
    details.resourceType !== "subFrame" &&
    !isSubframe(details) &&
    (details.initiatorOrigin === undefined || details.initiatorOrigin === desktopOrigin)
      ? gateway.requestHeaders(details.url, originHeaders ?? details.requestHeaders)
      : undefined;
}
