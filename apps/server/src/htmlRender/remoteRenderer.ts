import type { ThemeAppearance } from "@t3tools/shared/themePalettes";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import { loadPlaywright } from "../preview/ServerBrowserContexts.ts";
import type { ConsoleMessage, HtmlRenderBrowserError } from "./headlessChrome.ts";
import { publicProxy } from "./publicProxy.ts";

interface RemoteRenderOptions {
  readonly HtmlRenderBrowserError: typeof HtmlRenderBrowserError;
  readonly VIEWPORT_HEIGHT: number;
  readonly PAGE_URL: string;
  readonly PAGE_NAME: string;
  readonly MAX_CONSOLE_MESSAGES: number;
  readonly clipConsoleText: (text: string) => string;
  readonly CONSOLE_LEVELS: Readonly<Record<string, ConsoleMessage["level"]>>;
  readonly PREVIEW_EXPRESSION: string;
  readonly SETTLE_EXPRESSION: string;
  readonly MEASURE_EXPRESSION: string;
  readonly READ_TEXT_EXPRESSION: string;
  readonly TEXT_READ_TIMEOUT_MS: number;
}

const decodeHeight = Schema.decodeUnknownSync(Schema.Finite);
// The browser is on another machine. Only the server can reach its public-only SOCKS proxy.
export const remoteRenderer = Effect.fn("headlessChrome.remoteRenderer")(function* (
  endpoint: string,
  {
    HtmlRenderBrowserError,
    VIEWPORT_HEIGHT,
    PAGE_URL,
    PAGE_NAME,
    MAX_CONSOLE_MESSAGES,
    clipConsoleText,
    CONSOLE_LEVELS,
    PREVIEW_EXPRESSION,
    SETTLE_EXPRESSION,
    MEASURE_EXPRESSION,
    READ_TEXT_EXPRESSION,
    TEXT_READ_TIMEOUT_MS,
  }: RemoteRenderOptions,
) {
  const remoteOperation = <A>(run: () => Promise<A>) =>
    Effect.tryPromise({
      try: run,
      catch: () => new HtmlRenderBrowserError({ stage: "cdp", reason: "remote rendering failed" }),
    });
  const playwright = loadPlaywright();
  const proxy = yield* publicProxy.pipe(
    Effect.mapError(
      (cause) =>
        new HtmlRenderBrowserError({
          stage: "proxy_start",
          reason: "the preview proxy could not start",
          cause,
        }),
    ),
  );
  const browser = yield* Effect.acquireRelease(
    remoteOperation(() =>
      playwright.chromium.connectOverCDP(endpoint, {
        noDefaults: true,
        isLocal: false,
        timeout: 15_000,
      }),
    ),
    (connected) => Effect.promise(() => connected.close().catch(() => undefined)),
  );
  const openPage = Effect.fn("headlessChrome.openRemotePage")(function* (
    width: number,
    appearance: ThemeAppearance,
  ) {
    const context = yield* Effect.acquireRelease(
      remoteOperation(() =>
        browser.newContext({
          viewport: { width, height: VIEWPORT_HEIGHT },
          colorScheme: appearance,
          offline: true,
          acceptDownloads: false,
          serviceWorkers: "block",
        }),
      ),
      (value) => Effect.promise(() => value.close().catch(() => undefined)),
    );
    const requests = yield* Effect.acquireRelease(
      remoteOperation(() =>
        playwright.request.newContext({ proxy: { server: `socks5://127.0.0.1:${proxy.port}` } }),
      ),
      (value) => Effect.promise(() => value.dispose().catch(() => undefined)),
    );
    const page = yield* remoteOperation(() => context.newPage());
    const messages: ConsoleMessage[] = [];
    const record = (level: ConsoleMessage["level"], text: string) => {
      if (messages.length < MAX_CONSOLE_MESSAGES)
        messages.push({ level, text: clipConsoleText(text.replaceAll(PAGE_URL, PAGE_NAME)) });
    };
    page.on("console", (event) => record(CONSOLE_LEVELS[event.type()] ?? "log", event.text()));
    page.on("pageerror", (error) => record("error", error.message));
    const load = (body: Uint8Array, fragment: string, preview = false) =>
      remoteOperation(async () => {
        await context.addInitScript(
          "delete window.RTCPeerConnection; delete window.webkitRTCPeerConnection; window.open = () => null;",
        );
        await context.route("**/*", async (route) => {
          const request = route.request();
          const url = new URL(request.url());
          url.hash = "";
          if (
            url.href === PAGE_URL &&
            request.isNavigationRequest() &&
            request.frame() === page.mainFrame()
          ) {
            return route.fulfill({
              contentType: "text/html; charset=utf-8",
              body: Buffer.from(Buffer.from(body).toString("latin1"), "base64"),
            });
          }
          if (
            request.isNavigationRequest() ||
            request.method() !== "GET" ||
            !["http:", "https:"].includes(url.protocol)
          )
            return route.abort();
          const response = await requests
            .get(url.href, { timeout: 5000, maxRedirects: 0 })
            .catch(() => undefined);
          if (!response) return route.abort();
          try {
            await route.fulfill({ response });
          } finally {
            await response.dispose();
          }
        });
        await page.goto(PAGE_URL + fragment);
        const stretchable = await page.evaluate(preview ? PREVIEW_EXPRESSION : SETTLE_EXPRESSION);
        const measured = await page.evaluate(MEASURE_EXPRESSION);
        return {
          contentHeight: Math.max(0, Math.ceil(decodeHeight(measured))),
          hasStretchableSvgText: preview && stretchable === true,
        };
      });
    const screenshot = (height: number) =>
      remoteOperation(async () =>
        (
          await page.screenshot({
            clip: { x: 0, y: 0, width, height },
            fullPage: true,
            timeout: 10_000,
          })
        ).toString("base64"),
      );
    const readText = remoteOperation(async () =>
      String(await page.evaluate(READ_TEXT_EXPRESSION)),
    ).pipe(
      Effect.timeout(TEXT_READ_TIMEOUT_MS),
      Effect.orElseSucceed(() => ""),
    );
    return {
      load,
      readText,
      screenshot,
      consoleMessages: (): ReadonlyArray<ConsoleMessage> => messages,
      close: remoteOperation(() => context.close()).pipe(Effect.ignore),
    };
  });
  return { openPage, fakeIpNote: (): ReadonlyArray<ConsoleMessage> => [] };
});
