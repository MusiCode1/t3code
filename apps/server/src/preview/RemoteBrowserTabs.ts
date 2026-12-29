import {
  BUILT_IN_BROWSER_PROFILES,
  DEFAULT_BROWSER_PROFILE_ID,
  REMOTE_BROWSER_PROFILE,
} from "@t3tools/contracts/browserProfile";
import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  type PreviewOpenInput,
  PreviewRemoteUnavailableError,
  type PreviewSessionSnapshot,
} from "@t3tools/contracts/preview";
import * as Effect from "effect/Effect";
import * as Function from "effect/Function";
import * as Redacted from "effect/Redacted";
import type { CDPSession, FileChooser, Page } from "playwright-core";

import type { ServerConfig } from "../config.ts";
import type { RemoteBrowser } from "./RemoteBrowser.ts";
import type { ServerBrowserContexts } from "./ServerBrowserContexts.ts";
import * as ServerBrowserPage from "./ServerBrowserPage.ts";

type ProfileStatus = {
  readonly profiles: ReadonlyArray<{
    readonly id: string;
    readonly name: string;
    readonly incognito?: boolean;
    readonly connection?: RemoteBrowser["status"];
  }>;
  readonly defaultProfileId?: string;
};

type TabSnapshot = Pick<PreviewSessionSnapshot, "threadId" | "tabId" | "profileId">;

export interface RemoteBrowserPage {
  readonly page: Page;
  readonly kind: "borrowed" | "owned" | "scratch";
  readonly trackSession: (cdp: CDPSession) => void;
  readonly settled: (onFileChooser: (chooser: FileChooser) => void) => void;
  readonly release: () => void;
}

const isRemoteName = (requested: string) =>
  requested === REMOTE_BROWSER_PROFILE.id ||
  requested.toLowerCase() === REMOTE_BROWSER_PROFILE.name.toLowerCase();

/** Record listeners until setup settles so a borrowed page can be handed back without them. */
const watchPage = (
  browser: RemoteBrowser,
  page: Page,
  kind: RemoteBrowserPage["kind"],
  rollback: Array<() => Promise<void>>,
): RemoteBrowserPage => {
  const cleanups: Array<() => void> = [];
  const own = Object.getOwnPropertyDescriptor(page, "on");
  const on = page.on as (event: string, handler: (...args: Array<never>) => void) => Page;
  const off = page.off as typeof on;
  const record: typeof on = (event, handler) => {
    cleanups.push(() => void off.call(page, event, handler));
    return on.call(page, event, handler);
  };
  const restoreOn = () => {
    if (Object.getOwnPropertyDescriptor(page, "on")?.value !== record) return;
    if (own) Object.defineProperty(page, "on", own);
    else delete (page as { on?: unknown }).on;
  };
  let released = false;
  const release = () => {
    if (released) return;
    released = true;
    restoreOn();
    for (const cleanup of cleanups.splice(0)) cleanup();
    if (kind === "borrowed") browser.release(page);
  };
  rollback.push(async () => release());
  browser.reserve(page);
  Object.defineProperty(page, "on", { configurable: true, writable: true, value: record });
  page.on("popup", (popup) => browser.reserve(popup));

  return {
    page,
    kind,
    trackSession: (cdp) => {
      cleanups.push(() => void cdp.detach().catch(Function.constVoid));
    },
    // The file chooser listener comes and goes with whoever controls the tab.
    settled: (onFileChooser) => {
      cleanups.push(() => void page.off("filechooser", onFileChooser));
      restoreOn();
    },
    release,
  };
};

/** What the server browser does differently for tabs in an operator-configured Chrome. */
export const makeRemoteBrowserTabs = (
  config: Pick<
    ServerConfig["Service"],
    | "remoteBrowserOnly"
    | "remoteBrowserEndpoint"
    | "remoteBrowserTabOrigins"
    | "remoteBrowserDevHost"
  >,
  contexts: Pick<ServerBrowserContexts, "connectRemote" | "scratchPage">,
  tabKey: (threadId: string, tabId: string) => string,
) => {
  const only = config.remoteBrowserOnly === true;
  const browser = config.remoteBrowserEndpoint
    ? contexts.connectRemote(
        Redacted.value(config.remoteBrowserEndpoint),
        config.remoteBrowserTabOrigins ?? [],
      )
    : undefined;
  const profileId = only ? DEFAULT_BROWSER_PROFILE_ID : REMOTE_BROWSER_PROFILE.id;
  const refs = new Map<string, string>();
  const owns = (profile: string | undefined) => only || profile === REMOTE_BROWSER_PROFILE.id;
  const expect = (snapshot: TabSnapshot, ref: string) => {
    refs.set(tabKey(snapshot.threadId, snapshot.tabId), ref);
  };

  return {
    async withRemoteTabs<T>(
      status: T,
      threadId: ThreadId,
      discoverRemoteTabs: boolean | undefined,
      profileStatus: () => ProfileStatus,
    ) {
      if (!discoverRemoteTabs) return status;
      const remoteTabs = (await browser?.list(threadId)) ?? [];
      return { ...status, ...profileStatus(), remoteTabs };
    },
    only,
    profileId,
    expect,
    claim: (snapshot: TabSnapshot) => {
      if (!owns(snapshot.profileId)) return;
      if (!browser) throw new Error("Remote Chrome is not configured.");
      const key = tabKey(snapshot.threadId, snapshot.tabId);
      const ref = refs.get(key);
      refs.delete(key);
      return async (
        adopted: Page | undefined,
        isolated: boolean,
        rollback: Array<() => Promise<void>>,
      ) => {
        const kind = isolated ? "scratch" : ref === undefined ? "owned" : "borrowed";
        const page =
          adopted ??
          (kind === "scratch"
            ? await browser.scratchPage()
            : await browser.acquire(snapshot.threadId, ref));
        if (kind !== "borrowed") rollback.push(() => page.close());
        if (kind === "scratch") rollback.push(() => page.context().close());
        return watchPage(browser, page, kind, rollback);
      };
    },
    scratchPage: (page: RemoteBrowserPage | undefined) =>
      (page && browser ? browser : contexts).scratchPage(),
    close: () => browser?.close(),
    /** A remote Chrome cannot reach this machine's localhost by that name. */
    browserUrl: (url: string, remoteTab: RemoteBrowserPage | undefined) => {
      if (!remoteTab || !config.remoteBrowserDevHost) return url;
      const target = URL.parse(url);
      if (
        !target ||
        !["http:", "https:"].includes(target.protocol) ||
        !["localhost", "127.0.0.1", "[::1]"].includes(target.hostname)
      )
        return url;
      target.hostname = config.remoteBrowserDevHost;
      return target.href;
    },
    devHost: (remoteTab: RemoteBrowserPage | undefined) => {
      const host = remoteTab ? config.remoteBrowserDevHost : "localhost";
      if (host) return host;
      throw new Error(
        "Remote Chrome needs a browser-reachable dev server URL or T3CODE_CDP_DEV_HOST.",
      );
    },
    withProfileStatus: (local: () => ProfileStatus) => (): ProfileStatus => {
      if (only) {
        return {
          profiles: BUILT_IN_BROWSER_PROFILES.map((profile) => ({
            id: profile.id,
            name: profile.name,
            ...(profile.kind === "incognito" ? { incognito: true } : {}),
            connection: browser?.status ?? ("unavailable" as const),
          })),
          defaultProfileId: DEFAULT_BROWSER_PROFILE_ID,
        };
      }
      const status = local();
      if (!browser) return status;
      const { id, name } = REMOTE_BROWSER_PROFILE;
      return {
        ...status,
        profiles: [...status.profiles, { id, name, connection: browser.status }],
      };
    },
    withOpenProfile:
      (local: (requested: string | undefined) => string | undefined) =>
      (requested: string | undefined) => {
        if (only) {
          if (!requested || isRemoteName(requested)) return DEFAULT_BROWSER_PROFILE_ID;
          const builtIn = BUILT_IN_BROWSER_PROFILES.find(
            (profile) => profile.id === requested.toLowerCase(),
          );
          if (builtIn) return builtIn.id;
          throw new ServerBrowserPage.ServerBrowserOperationError({
            tag: "PreviewAutomationUnknownProfileError",
            message: "Choose Default or Incognito on this remote-only environment.",
          });
        }
        if (requested === undefined || !isRemoteName(requested)) return local(requested);
        if (!browser) throw new Error("Remote Chrome is not configured.");
        return REMOTE_BROWSER_PROFILE.id;
      },
    /** What the user's own tab shows when remote Chrome could not open it. */
    openFailure: (snapshot: PreviewSessionSnapshot) =>
      !owns(snapshot.profileId) || snapshot.automationOwner !== undefined
        ? undefined
        : ({
            _tag: "LoadFailed",
            url: snapshot.navStatus._tag === "Idle" ? "about:blank" : snapshot.navStatus.url,
            title: "",
            code: -2,
            description:
              "Could not open Remote Chrome. Check the environment's CDP connection, then reopen the tab.",
          } as const),
    clearProfile: async (profile: string, clear: (profile: string) => Promise<unknown>) => {
      if (owns(profile)) throw new Error("Remote Chrome manages this profile.");
      await clear(profile);
    },
    list: Effect.fn("ServerBrowser.remoteTabs")(function* (threadId: ThreadId) {
      if (!browser) return yield* new PreviewRemoteUnavailableError();
      return yield* Effect.tryPromise({
        try: () => browser.list(threadId),
        catch: () => new PreviewRemoteUnavailableError(),
      });
    }),
    attach: <E extends { readonly _tag: string }>(
      openTab: (
        input: PreviewOpenInput & {
          readonly runtime: "server";
          readonly beforePublish: (snapshot: PreviewSessionSnapshot) => void;
        },
      ) => Effect.Effect<unknown, E>,
    ) =>
      Effect.fn("ServerBrowser.attachRemoteTab")(function* (input: PreviewOpenInput, ref: string) {
        if (!browser || input.url !== undefined || input.profileId !== undefined)
          return yield* new PreviewRemoteUnavailableError();
        let opened: PreviewSessionSnapshot | undefined;
        yield* openTab({
          ...input,
          profileId,
          runtime: "server",
          beforePublish: (snapshot) => {
            opened = snapshot;
            expect(snapshot, ref);
          },
        }).pipe(
          Effect.tapError((cause) => Effect.logDebug("Remote tab attachment failed", cause._tag)),
          Effect.mapError(() => new PreviewRemoteUnavailableError()),
        );
        if (!opened) return yield* new PreviewRemoteUnavailableError();
        return opened;
      }),
  };
};
