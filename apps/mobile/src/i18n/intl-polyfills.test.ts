// fork(voice-controls) import-isolated-bootstrap-test
import * as NodeChildProcess from "node:child_process";
import * as NodeModule from "node:module";
import * as NodeURL from "node:url";
import * as NodeUtil from "node:util";
import { afterAll, beforeAll, describe, expect, it, onTestFinished, vi } from "vite-plus/test";

vi.mock("react-native", () => ({ Platform: { OS: "android" } }));

const native = {
  localeCompare: String.prototype.localeCompare,
  toLocaleString: Date.prototype.toLocaleString,
  toLocaleDateString: Date.prototype.toLocaleDateString,
  toLocaleTimeString: Date.prototype.toLocaleTimeString,
  displayNames: Object.getOwnPropertyDescriptor(Intl, "DisplayNames"),
  pluralRules: Object.getOwnPropertyDescriptor(Intl, "PluralRules"),
  segmenter: Object.getOwnPropertyDescriptor(Intl, "Segmenter"),
};
const timeZone = process.env.TZ;
// fork(voice-controls) prepare-bootstrap-child
const execFileAsync = NodeUtil.promisify(NodeChildProcess.execFile);

function restoreIntlProperty(
  key: "DisplayNames" | "PluralRules" | "Segmenter",
  descriptor: PropertyDescriptor | undefined,
) {
  if (descriptor) Object.defineProperty(Intl, key, descriptor);
  else delete (Intl as Partial<typeof Intl>)[key];
}

describe("intl-polyfills", () => {
  beforeAll(async () => {
    await import("./intl-polyfills");
  });
  afterAll(() => {
    String.prototype.localeCompare = native.localeCompare;
    Date.prototype.toLocaleString = native.toLocaleString;
    Date.prototype.toLocaleDateString = native.toLocaleDateString;
    Date.prototype.toLocaleTimeString = native.toLocaleTimeString;
    restoreIntlProperty("DisplayNames", native.displayNames);
    restoreIntlProperty("PluralRules", native.pluralRules);
    restoreIntlProperty("Segmenter", native.segmenter);
    vi.resetModules();
    if (timeZone === undefined) delete process.env.TZ;
    else process.env.TZ = timeZone;
  });

  it("installs DisplayNames and PluralRules directly via polyfill-force with locale data", () => {
    const require = NodeModule.createRequire(import.meta.url);
    expect(
      Boolean(require.cache[require.resolve("@formatjs/intl-displaynames/should-polyfill")]),
    ).toBe(false);
    expect(
      Boolean(require.cache[require.resolve("@formatjs/intl-pluralrules/should-polyfill")]),
    ).toBe(false);
    expect((Intl.DisplayNames as { polyfilled?: boolean }).polyfilled).toBe(true);
    expect((Intl.PluralRules as { polyfilled?: boolean }).polyfilled).toBe(true);
    expect(new Intl.DisplayNames(["en"], { type: "language" }).of("fr")).toBe("French");
    expect(new Intl.PluralRules("pl").select(2)).toBe("few");
  });

  it("preserves native Segmenter without evaluating the fallback", () => {
    const require = NodeModule.createRequire(import.meta.url);
    expect(Intl.Segmenter).toBe(native.segmenter?.value);
    expect(require.cache[require.resolve("@formatjs/intl-segmenter/polyfill.js")]).toBeUndefined();
  });

  it("can read Hebrew immediately after bootstrapping without Segmenter and flushes once", async () => {
    // fork(voice-controls) test-fresh-segmenter-loader
    const testName = expect.getState().currentTestName;
    if (testName === undefined) throw new Error("Missing test name");
    // Node keeps required ESM evaluated after require.cache eviction; each bootstrap needs a fresh loader.
    if (process.env.T3_SEGMENTER_TEST_CASE !== testName) {
      const run = execFileAsync(
        "vp",
        [
          "test",
          "run",
          "--project",
          "unit",
          NodeURL.fileURLToPath(import.meta.url),
          "-t",
          `^${testName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`,
        ],
        {
          cwd: NodeURL.fileURLToPath(new URL("../../", import.meta.url)),
          env: { ...process.env, T3_SEGMENTER_TEST_CASE: testName },
        },
      );
      onTestFinished(() => {
        if (run.child.exitCode === null) run.child.kill();
      });
      const { stdout } = await run;
      expect(stdout).toContain("SEGMENTER_BOOTSTRAP_VERIFIED");
      return;
    }
    const require = NodeModule.createRequire(import.meta.url);
    const polyfillPath = require.resolve("@formatjs/intl-segmenter/polyfill.js");
    const cached = require.cache[polyfillPath];
    const descriptor = Object.getOwnPropertyDescriptor(Intl, "Segmenter");
    try {
      Reflect.deleteProperty(Intl, "Segmenter");
      delete require.cache[polyfillPath];
      vi.resetModules();
      await import("./intl-polyfills");
      expect(typeof Intl.Segmenter).toBe("function");
      expect(require.cache[polyfillPath]).toBeDefined();
      const { createReadAloudTextProcessor } = await import("../features/read-aloud/readAloudText");
      const processor = createReadAloudTextProcessor({
        locale: "he",
        labels: {
          codeBlock: "קוד",
          codeBlockWithLang: (lang: string) => `קוד ${lang}`,
          image: "תמונה",
          link: "קישור",
        },
      });
      const text =
        "שָׁלוֹם עוֹלָם. הוא אמר ״שלום״ וגם ד״ר לוי הגיע. המחיר 3.14 שקלים! \u200fעברית ו-English ביחד 👨‍👩‍👧‍👦. סוף בלי נקודה";
      const emitted: string[] = [];
      let previousEnd = 0;
      let segmentIndex = 0;
      const update = (prefix: string, completed: boolean) => {
        const result = processor.update({ itemId: "hebrew", text: prefix, completed });
        if (result.kind !== "segments") throw new Error("Expected segments");
        for (const segment of result.segments) {
          expect(segment.range.start).toBe(previousEnd);
          expect(segment.order.segmentIndex).toBe(segmentIndex++);
          previousEnd = segment.range.end;
          emitted.push(segment.text);
        }
        return result.segments;
      };
      let prefix = "";
      for (const token of text.split(/(?<= )/)) {
        prefix += token;
        update(prefix, false);
      }
      expect(update(text, true).length).toBeGreaterThan(0);
      expect(update(text, true)).toEqual([]);
      const normalize = (value: string) => value.replace(/\s+/g, " ").trim();
      expect(normalize(emitted.join(" "))).toBe(normalize(text.replace(/\u200f/g, "")));
      expect(emitted.join(" ")).toContain("3.14");
      expect(emitted.join(" ")).toContain("👨‍👩‍👧‍👦");
      // fork(voice-controls) confirm-bootstrap-child
      process.stdout.write("SEGMENTER_BOOTSTRAP_VERIFIED\n");
    } finally {
      restoreIntlProperty("Segmenter", descriptor);
      if (cached) require.cache[polyfillPath] = cached;
      else delete require.cache[polyfillPath];
      vi.resetModules();
    }
  });

  it("follows a device time zone change", () => {
    const date = new Date(Date.UTC(2026, 0, 31, 12));
    process.env.TZ = "UTC";
    const utc = date.toLocaleTimeString("en-US");
    process.env.TZ = "Asia/Kolkata";
    expect(date.toLocaleTimeString("en-US")).not.toBe(utc);
    expect(date.toLocaleTimeString("en-US")).toBe(native.toLocaleTimeString.call(date, "en-US"));

    const options = { hour: "numeric", minute: "2-digit" } as const;
    process.env.TZ = "America/New_York";
    new Date(Date.UTC(2026, 6, 31, 12)).toLocaleTimeString([], options);
    process.env.TZ = "America/Santo_Domingo";
    expect(date.toLocaleTimeString([], options)).toBe(
      native.toLocaleTimeString.call(date, [], options),
    );
  });

  it("keeps plural answers apart for rules that differ", () => {
    const counts = [0, 1, 2, 5, 21];
    const ask = (rules: Intl.PluralRules) => counts.map((count) => rules.select(count));
    expect(ask(new Intl.PluralRules("en"))).toEqual(["other", "one", "other", "other", "other"]);
    expect(ask(new Intl.PluralRules("en", { type: "ordinal" }))).toEqual([
      "other",
      "one",
      "two",
      "other",
      "one",
    ]);
    expect(ask(new Intl.PluralRules("ru"))).toEqual(["many", "one", "few", "many", "one"]);
    expect(new Intl.PluralRules("en", { minimumFractionDigits: 1 }).select(1)).toBe("other");
    expect(new Intl.PluralRules("en").select(1)).toBe("one");
  });
});
