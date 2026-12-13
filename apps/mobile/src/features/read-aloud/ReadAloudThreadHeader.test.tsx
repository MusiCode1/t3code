import { act, createContext, use, type ComponentProps, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";
import { ReadAloudThreadHeader } from "./ReadAloudThreadHeader";
import type { ThreadHeader } from "../threads/ThreadHeader";
import type { ReadAloudSessionState } from "./readAloudSession";

const focus = createContext(true);
const navigation = { isFocused: () => true };
const mocks = vi.hoisted(() => ({
  platform: process.env.T3_MOBILE_TEST_PLATFORM === "android" ? "android" : "ios",
  sessions: [] as Array<{
    dispose: ReturnType<typeof vi.fn>;
    toggle: ReturnType<typeof vi.fn>;
    ref: { environmentId: string; threadId: string };
  }>,
}));
vi.mock("@react-navigation/native", () => ({
  useIsFocused: () => use(focus),
  useNavigation: () => navigation,
}));
vi.mock("react-native", () => ({
  View: "div",
  Platform: {
    get OS() {
      return mocks.platform;
    },
  },
}));
vi.mock("../../components/ui/AppText", () => ({
  AppText: ({ children }: { children: ReactNode }) => <span>{children}</span>,
}));
vi.mock("./readAloudEnvironment", () => ({
  createEnvironmentReadAloudSession(options: {
    ref: { environmentId: string; threadId: string };
    changed(): void;
  }) {
    let state: ReadAloudSessionState = {
      controller: { kind: "off" },
      failure: null,
      playback: null,
    };
    const session = {
      ref: options.ref,
      getSnapshot: () => state,
      toggle: vi.fn(() => {
        state = { ...state, controller: { kind: "starting" } };
        options.changed();
      }),
      dispose: vi.fn(),
      pause: vi.fn(),
      play: vi.fn(),
      previous: vi.fn(),
      next: vi.fn(),
    };
    mocks.sessions.push(session);
    return session;
  },
}));
vi.mock("../threads/ThreadHeader", () => ({
  ThreadHeader: (props: ComponentProps<typeof ThreadHeader>) => (
    <div>
      <span>{props.title}</span>
      {props.readAloudActions?.map((action) => (
        <button key={action.accessibilityLabel} onClick={action.onPress}>
          {action.accessibilityLabel}
        </button>
      ))}
    </div>
  ),
}));
const header = {
  title: "Thread",
  subtitle: "Project",
  hasThreadCwd: false,
  cwd: null,
} as ComponentProps<typeof ThreadHeader>;
const ref = (id: string) => ({
  environmentId: EnvironmentId.make("one"),
  threadId: ThreadId.make(id),
});

it.runIf(process.env.T3_MOBILE_TEST_PLATFORM === "android")(
  "binds a no-cwd header to its actual ref and disposes retained routes when focus or ref changes",
  async () => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    using _globals = { [Symbol.dispose]: () => vi.unstubAllGlobals() };
    mocks.sessions.length = 0;
    const container = document.createElement("div");
    const root = createRoot(container);
    using _root = { [Symbol.dispose]: () => act(() => root.unmount()) };
    const render = (selected: "a" | "b", firstId = "a") =>
      act(() =>
        root.render(
          <>
            <focus.Provider value={selected === "a"}>
              <ReadAloudThreadHeader thread={ref(firstId)} header={header} />
            </focus.Provider>
            <focus.Provider value={selected === "b"}>
              <ReadAloudThreadHeader thread={ref("b")} header={header} />
            </focus.Provider>
          </>,
        ),
      );
    await render("a");
    expect(mocks.sessions).toHaveLength(1);
    expect(mocks.sessions[0]!.ref).toEqual(ref("a"));
    const button = container.querySelector("button");
    expect(button?.textContent).toBe("Turn on read aloud");
    await act(() => button?.click());
    expect(container.textContent).toContain("Preparing read aloud…");
    await render("b");
    expect(mocks.sessions[0]!.dispose).toHaveBeenCalledOnce();
    expect(mocks.sessions[1]!.ref).toEqual(ref("b"));
    await render("a", "c");
    expect(mocks.sessions[1]!.dispose).toHaveBeenCalledOnce();
    expect(mocks.sessions[2]!.ref).toEqual(ref("c"));
  },
);

it("does not offer activation without an active thread ref", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  using _globals = { [Symbol.dispose]: () => vi.unstubAllGlobals() };
  mocks.sessions.length = 0;
  const container = document.createElement("div");
  const root = createRoot(container);
  using _root = { [Symbol.dispose]: () => act(() => root.unmount()) };
  await act(() => root.render(<ReadAloudThreadHeader thread={undefined} header={header} />));
  expect(container.querySelector("button")).toBeNull();
  expect(mocks.sessions).toHaveLength(0);
});

it.runIf(process.env.T3_MOBILE_TEST_PLATFORM !== "android")(
  "does not offer Android read aloud in the iOS build",
  async () => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    using _globals = { [Symbol.dispose]: () => vi.unstubAllGlobals() };
    mocks.sessions.length = 0;
    const container = document.createElement("div");
    const root = createRoot(container);
    using _root = { [Symbol.dispose]: () => act(() => root.unmount()) };
    await act(() => root.render(<ReadAloudThreadHeader thread={ref("ios")} header={header} />));
    expect(mocks.sessions).toHaveLength(0);
    expect(container.querySelector("button")).toBeNull();
  },
);
