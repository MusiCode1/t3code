// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-timers -- Playwright attaches to an operator-configured Chrome.
import * as NodeCrypto from "node:crypto";
import type { Browser, BrowserContext, Page } from "playwright-core";

// One frozen renderer must not hold up the whole list of available tabs.
const readTitle = async (page: Page) => {
  const deadline = Promise.withResolvers<null>();
  const timer = setTimeout(() => deadline.resolve(null), 1_000);
  try {
    return await Promise.race([page.title(), deadline.promise]);
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
};

export class RemoteBrowser {
  private connection: Promise<Browser> | undefined;
  private closed = false;
  private availability: "idle" | "connected" | "unavailable" = "idle";
  get status() {
    return this.availability;
  }

  private pages = new WeakMap<Page, string>();
  private readonly assigned = new WeakSet<Page>();
  private readonly key = NodeCrypto.randomUUID();

  private readonly connect: () => Promise<Browser>;
  private readonly tabOrigins: ReadonlySet<string>;

  constructor(connect: () => Promise<Browser>, tabOrigins: ReadonlySet<string>) {
    this.connect = connect;
    this.tabOrigins = tabOrigins;
  }

  private async context(): Promise<BrowserContext> {
    if (this.closed) throw new Error("The remote browser connection is closed.");
    if (!this.connection) {
      const connecting = this.connect().then((browser) => {
        browser.once("disconnected", () => {
          if (this.connection === connecting) {
            this.connection = undefined;
            this.pages = new WeakMap();
            this.availability = "unavailable";
          }
        });
        this.availability = "connected";
        return browser;
      });
      this.connection = connecting;
      void connecting.catch(() => {
        if (this.connection === connecting) {
          this.connection = undefined;
          this.availability = "unavailable";
        }
      });
    }
    const browser = await this.connection.catch(() => {
      // Playwright's error can contain the endpoint and its credentials.
      throw new Error("Remote Chrome is unavailable. Check the server's CDP connection.");
    });
    const context = browser.contexts()[0];
    if (this.closed || !context || !browser.isConnected())
      throw new Error("Remote Chrome disconnected.");
    return context;
  }

  private ref(threadId: string, page: Page) {
    let id = this.pages.get(page);
    if (!id) {
      id = NodeCrypto.randomUUID();
      this.pages.set(page, id);
    }
    return NodeCrypto.createHmac("sha256", this.key)
      .update(JSON.stringify([threadId, id]))
      .digest("hex");
  }

  private available(page: Page) {
    const origin = URL.parse(page.url())?.origin;
    return (
      !page.isClosed() &&
      !this.assigned.has(page) &&
      origin !== undefined &&
      this.tabOrigins.has(origin)
    );
  }

  async list(threadId: string) {
    const context = await this.context();
    const pages = context
      .pages()
      .filter((page) => this.available(page))
      .slice(0, 100);
    const entries = await Promise.all(
      pages.map(async (page) => {
        const title = await readTitle(page);
        return title !== null && this.available(page)
          ? [{ ref: this.ref(threadId, page), title: title.slice(0, 256) }]
          : [];
      }),
    );
    return entries.flat();
  }

  async acquire(threadId: string, ref?: string) {
    const context = await this.context();
    if (ref === undefined) {
      const page = await context.newPage();
      if (this.closed) {
        await page.close();
        throw new Error("The remote browser connection is closed.");
      }
      this.assigned.add(page);
      return page;
    }
    // No await between checking a free page and reserving it for the caller.
    const page = context
      .pages()
      .find((candidate) => this.available(candidate) && this.ref(threadId, candidate) === ref);
    if (!page) throw new Error("This remote tab is no longer available. List remote tabs again.");
    this.assigned.add(page);
    this.pages.delete(page);
    return page;
  }

  reserve(page: Page) {
    this.assigned.add(page);
  }

  release(page: Page) {
    this.assigned.delete(page);
  }

  async scratchPage() {
    const browser = (await this.context()).browser();
    if (!browser) throw new Error("Remote Chrome disconnected.");
    return browser.newPage();
  }

  async close() {
    this.closed = true;
    // close() on an attached Playwright Browser disconnects the transport.
    const browser = await this.connection?.catch(() => undefined);
    await browser?.close();
  }
}
