import {
  accessTokenExpiry,
  accessTokenHeader,
} from "@t3tools/gateway-auth-cloudflare/client/driver";
import { secureOrigin } from "@t3tools/gateway-auth-core/core";
import { safeStorage } from "electron";
import type * as Electron from "electron";
// oxlint-disable-next-line effecttsgo/node-builtin-import -- the Electron main adapter generates opaque IPC attempt IDs using the OS source.
import * as NodeCrypto from "node:crypto";
import { type CredentialFile, createAccessCredentials } from "./accessCredentials.ts";
import { createHandoff } from "./handoff.ts";
import { openSignInWindow } from "./signInWindow.ts";

const attemptLifetimeMs = 5 * 60 * 1_000;

type Attempt = {
  readonly id: string;
  readonly origin: string;
  readonly parent: Electron.BrowserWindow;
  readonly handoff: ReturnType<typeof createHandoff>;
  readonly controller: AbortController;
  readonly dispose: () => void;
  phase: "prepared" | "browser" | "pairing" | "committing";
  token?: string;
};

let attempt: Attempt | undefined;
let browserOpen = false;
let credentials: Awaited<ReturnType<typeof createAccessCredentials>> | undefined;
let currentTime = Date.now;

export async function initializeAccessCredentials(
  file: CredentialFile,
  platform: NodeJS.Platform,
  now: () => number,
) {
  currentTime = now;
  credentials ??= await createAccessCredentials(
    file,
    {
      isEncryptionAvailable: () =>
        safeStorage.isEncryptionAvailable() &&
        (platform !== "linux" ||
          !["basic_text", "unknown"].includes(safeStorage.getSelectedStorageBackend())),
      encryptString: (value) => safeStorage.encryptString(value),
      decryptString: (value) => safeStorage.decryptString(value),
    },
    now,
  );
}

function endSignIn(current: Attempt) {
  if (attempt !== current) return;
  attempt = undefined;
  current.dispose();
  current.controller.abort();
}

function beginSignIn(url: string, parent: Electron.BrowserWindow) {
  const origin = secureOrigin(url);
  if (origin === null || attempt !== undefined || browserOpen || credentials === undefined)
    return null;
  credentials.assertAvailable();
  const handoff = createHandoff(origin);
  const contents = parent.webContents;
  const cancel = () => {
    // Once persistence starts, complete it even if the window closes or the deadline passes.
    if (current.phase !== "committing") endSignIn(current);
  };
  const onNavigation = (details: { isMainFrame: boolean; isSameDocument: boolean }) => {
    if (details.isMainFrame && !details.isSameDocument) cancel();
  };
  const deadline = AbortSignal.timeout(attemptLifetimeMs);
  const current: Attempt = {
    id: NodeCrypto.randomUUID(),
    origin,
    parent,
    handoff,
    controller: new AbortController(),
    phase: "prepared",
    dispose: () => {
      deadline.removeEventListener("abort", cancel);
      contents.removeListener("did-start-navigation", onNavigation);
      contents.removeListener("destroyed", cancel);
    },
  };
  attempt = current;
  deadline.addEventListener("abort", cancel, { once: true });
  contents.on("did-start-navigation", onNavigation);
  contents.once("destroyed", cancel);
  return { id: current.id, code: handoff.code };
}

async function openSignIn(id: string, parent: Electron.BrowserWindow) {
  const current = attempt;
  if (current?.id !== id || current.parent !== parent || current.phase !== "prepared") return null;
  current.phase = "browser";
  browserOpen = true;
  try {
    const callback = await openSignInWindow(
      parent,
      current.handoff.url,
      current.origin,
      current.controller.signal,
    );
    if (attempt !== current || callback === null) return null;
    const { pairingCredential, accessToken } = current.handoff.read(callback, currentTime());
    current.token = accessToken;
    current.phase = "pairing";
    return { origin: current.origin, pairingCredential };
  } finally {
    browserOpen = false;
    if (current.phase !== "pairing") endSignIn(current);
  }
}

async function finishSignIn(id: string, parent: Electron.BrowserWindow, paired: boolean) {
  const current = attempt;
  if (current?.id !== id || current.parent !== parent || current.phase === "committing")
    return false;
  try {
    if (
      !paired ||
      current.phase !== "pairing" ||
      current.token === undefined ||
      credentials === undefined
    ) {
      return false;
    }
    current.phase = "committing";
    await credentials.save(current.origin, current.token, () => attempt === current);
    return attempt === current;
  } finally {
    endSignIn(current);
  }
}

function requestCredential(url: string, includePending: boolean) {
  const origin = secureOrigin(url);
  if (origin === null) return undefined;
  const pending = includePending && attempt?.origin === origin ? attempt?.token : undefined;
  return pending !== undefined && accessTokenExpiry(pending) > currentTime()
    ? pending
    : credentials?.token(origin);
}

export const desktopAccess = {
  beginSignIn,
  openSignIn,
  finishSignIn,
  status: (url: string) => credentials?.status(url) ?? "unavailable",
  async forget(url: string) {
    if (attempt !== undefined && attempt.origin === secureOrigin(url)) endSignIn(attempt);
    await credentials?.forget(url);
  },
};

export function accessRequestHeaders(url: string, headers: Record<string, string>) {
  const token = requestCredential(url, true);
  const carriedHeader = Object.keys(headers).filter(
    (name) => name.toLowerCase() === accessTokenHeader,
  );
  if (token === undefined && carriedHeader.length === 0) return undefined;
  // Chromium can carry custom headers through a redirect. Re-evaluate the exact origin each hop.
  const next = { ...headers };
  for (const header of carriedHeader) delete next[header];
  if (token !== undefined) next[accessTokenHeader] = token;
  return next;
}

export function fetchAccessMedia(
  session: Pick<Electron.Session, "fetch">,
  url: string,
  init: RequestInit,
) {
  const token = requestCredential(url, false);
  return session.fetch(
    url,
    token === undefined
      ? init
      : { ...init, redirect: "error", headers: { [accessTokenHeader]: token } },
  );
}

export function accessWebSocketOptions(url: URL) {
  const token = requestCredential(url.href, false);
  return token === undefined
    ? undefined
    : {
        headers: { [accessTokenHeader]: token },
        followRedirects: false,
      };
}
