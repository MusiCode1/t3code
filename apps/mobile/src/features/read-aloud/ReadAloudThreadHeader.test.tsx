import { act, createContext, use, type ComponentProps, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";
import { ReadAloudControlsBar } from "./ReadAloudControlsBar";
import { ReadAloudThreadHeader } from "./ReadAloudThreadHeader";
import { createReadAloudThreadControls } from "./readAloudThreadControls";
import type { ThreadHeader } from "../threads/ThreadHeader";
import type { ReadAloudSessionState } from "./readAloudSession";

const focus = createContext(true);
const navigation = { isFocused: () => true };
const mocks = vi.hoisted(() => ({
  platform: process.env.T3_MOBILE_TEST_PLATFORM === "android" ? "android" : "ios",
  sessions: [] as Array<{
    dispose: ReturnType<typeof vi.fn>;
    toggle: ReturnType<typeof vi.fn>;
    pause: ReturnType<typeof vi.fn>;
    previous: ReturnType<typeof vi.fn>;
    setState(next: ReadAloudSessionState): void;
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
vi.mock("../../state/session", () => ({ readEnvironmentScope: () => true }));
vi.mock("../../components/ui/IconButton", () => ({
  IconButton: ({
    accessibilityLabel,
    disabled,
    onPress,
  }: {
    accessibilityLabel: string;
    disabled?: boolean;
    onPress(): void;
  }) => <button aria-label={accessibilityLabel} disabled={disabled} onClick={onPress} />,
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
      setState(next: ReadAloudSessionState) {
        state = next;
        options.changed();
      },
      toggle: vi.fn(() => {
        state = {
          controller: { kind: state.controller.kind === "off" ? "starting" : "off" },
          failure: null,
          playback: null,
        };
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
  "shares a single session across controls and rejects actions from earlier generations and routes",
  async () => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    using _globals = { [Symbol.dispose]: () => vi.unstubAllGlobals() };
    mocks.sessions.length = 0;
    const container = document.createElement("div");
    const root = createRoot(container);
    using _root = { [Symbol.dispose]: () => act(() => root.unmount()) };
    const controlsA = createReadAloudThreadControls();
    const controlsB = createReadAloudThreadControls();
    const render = (selected: "a" | "b", firstId = "a") =>
      act(() =>
        root.render(
          <>
            <focus.Provider value={selected === "a"}>
              <ReadAloudThreadHeader
                thread={ref(firstId)}
                controls={controlsA}
                canOperate
                header={header}
              />
              <ReadAloudControlsBar thread={ref(firstId)} controls={controlsA} canOperate />
            </focus.Provider>
            <focus.Provider value={selected === "b"}>
              <ReadAloudThreadHeader
                thread={ref("b")}
                controls={controlsB}
                canOperate
                header={header}
              />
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
    const first = mocks.sessions[0]!;
    const active: ReadAloudSessionState = {
      controller: { kind: "active", generation: "first", ref: ref("a") },
      failure: null,
      playback: {
        requested: true,
        previous: true,
        next: false,
        waiting: false,
        rateLimited: false,
      },
    };
    await act(() => first.setState(active));
    const previous = container.querySelector<HTMLButtonElement>(
      'button[aria-label="Previous read-aloud segment"]',
    );
    expect(previous?.disabled).toBe(false);
    await act(() => previous?.click());
    expect(first.previous).toHaveBeenCalledOnce();

    const oldView = controlsA.getSnapshot()!;
    const turnOff = () =>
      Array.from(container.querySelectorAll("button")).find(
        (element) => element.textContent === "Turn off read aloud",
      );
    await act(() => turnOff()?.click());
    await act(() =>
      container
        .querySelector<HTMLButtonElement>('button[aria-label="Turn on read aloud"]')
        ?.click(),
    );
    await act(() =>
      first.setState({
        ...active,
        controller: { kind: "active", generation: "second", ref: ref("a") },
      }),
    );
    await act(() => oldView.invoke("pause"));
    expect(first.pause).not.toHaveBeenCalled();
    expect(mocks.sessions).toHaveLength(1);
    const currentView = controlsA.getSnapshot()!;
    await render("b");
    expect(first.dispose).toHaveBeenCalledOnce();
    expect(mocks.sessions[1]!.ref).toEqual(ref("b"));
    await act(() => {
      currentView.invoke("pause");
      first.setState(active);
    });
    expect(first.pause).not.toHaveBeenCalled();
    expect(controlsA.getSnapshot()).toBeNull();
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
  await act(() =>
    root.render(
      <ReadAloudThreadHeader
        thread={undefined}
        controls={createReadAloudThreadControls()}
        canOperate
        header={header}
      />,
    ),
  );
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
    await act(() =>
      root.render(
        <ReadAloudThreadHeader
          thread={ref("ios")}
          controls={createReadAloudThreadControls()}
          canOperate
          header={header}
        />,
      ),
    );
    expect(mocks.sessions).toHaveLength(0);
    expect(container.querySelector("button")).toBeNull();
  },
);
