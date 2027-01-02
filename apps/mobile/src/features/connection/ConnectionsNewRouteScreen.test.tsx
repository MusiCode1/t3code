import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ComponentProps, ReactNode } from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";

const { Children, harness } = vi.hoisted(() => ({
  Children: ({ children }: { children?: ReactNode }) => <>{children}</>,
  harness: {
    // The app-wide error slot other features (composer sends, branch refreshes) write to.
    pendingConnectionError: null as string | null,
    connectPress: vi.fn(),
    probe: vi.fn(),
    session: vi.fn(),
    available: vi.fn(),
    cloudConfigured: false,
    android: false,
    certificates: new Set<string>(),
    chooseCertificate: vi.fn(async (origin: string, _replace: boolean) => {
      harness.certificates.add(origin);
      return true;
    }),
    forgetCertificate: vi.fn(async (origin: string) => {
      harness.certificates.delete(origin);
    }),
    isFocused: true,
    navigation: {
      canGoBack: () => true,
      goBack: vi.fn(),
      dispatch: vi.fn(),
      isFocused: () => harness.isFocused,
    },
    leaveSettingsPage: vi.fn(),
    haptics: vi.fn(async () => {}),
  },
}));

vi.mock("react-native", () => ({
  Platform: {
    get OS() {
      return harness.android ? "android" : "ios";
    },
  },
  ActivityIndicator: () => null,
  View: Children,
  Pressable: Children,
  Linking: { openSettings: vi.fn() },
  StyleSheet: { absoluteFill: {} },
}));
vi.mock("react-native-svg", () => ({
  default: Children,
  Defs: Children,
  RadialGradient: Children,
  Rect: () => null,
  Stop: () => null,
}));
vi.mock("react-native-safe-area-context", () => ({ useSafeAreaInsets: () => ({ bottom: 0 }) }));
vi.mock("@react-navigation/native", () => ({
  StackActions: { replace: vi.fn() },
  useIsFocused: () => harness.isFocused,
  useNavigation: () => harness.navigation,
  useRoute: () => ({ name: "ConnectionsNew" }),
}));
vi.mock("@effect/atom-react", () => ({ useAtomValue: () => null }));
vi.mock("@clerk/expo", () => ({ useAuth: () => ({ isLoaded: false, isSignedIn: false }) }));
vi.mock("expo", () => ({
  requireOptionalNativeModule: () => ({
    supportsClientCertificateEnrollment: () => harness.android,
    hasClientCertificateBinding: (origin: string) => harness.certificates.has(origin),
    chooseClientCertificate: harness.chooseCertificate,
    forgetClientCertificate: harness.forgetCertificate,
  }),
}));
vi.mock("../../components/ui/Button", () => ({
  Button: ({
    label,
    disabled,
    onPress,
  }: {
    readonly label: string;
    readonly disabled?: boolean;
    readonly onPress: () => void;
  }) => (
    <button disabled={disabled} onClick={onPress}>
      {label}
    </button>
  ),
}));
vi.mock("expo-camera", () => ({
  CameraView: () => null,
  useCameraPermissions: () => [null, vi.fn()],
}));
vi.mock("expo-haptics", () => ({
  notificationAsync: harness.haptics,
  NotificationFeedbackType: { Success: "success", Error: "error" },
}));
vi.mock("../../components/ui/ListRow", () => ({
  ListRow: ({
    label,
    description,
    onPress,
  }: {
    readonly label: string;
    readonly description?: string;
    readonly onPress: () => void;
  }) => (
    <button onClick={onPress}>
      {label}
      {description}
    </button>
  ),
}));
vi.mock("../../components/ui/Dialog", () => ({ alert: vi.fn() }));
vi.mock("../../lib/gateway", () => ({
  gatewayAuth: { available: harness.available, probe: harness.probe, session: harness.session },
  probeGatewayForPairing: harness.probe,
}));
vi.mock("../../components/ui/ScreenScrollView", () => ({ ScreenScrollView: Children }));
vi.mock("../../components/ui/AppText", () => ({
  AppText: ({ children }: { children?: ReactNode }) => <span>{children}</span>,
  AppTextInput: ({
    accessibilityLabel,
    value,
    onChangeText,
  }: {
    accessibilityLabel: string;
    value: string;
    onChangeText: (value: string) => void;
  }) => (
    <input
      aria-label={accessibilityLabel}
      value={value}
      onChange={(event) => onChangeText(event.currentTarget.value)}
    />
  ),
}));
vi.mock("../../components/ui/FrostedCutout", () => ({ FrostedCutout: () => null }));
vi.mock("../../components/ui/AppSymbol", () => ({ SymbolView: () => null }));
vi.mock("../../lib/useUniwindTheme", () => ({ useUniwindTheme: () => ({}) }));
vi.mock("../settings/appearance/AppearancePreferencesProvider", () => ({
  useAppearancePreferences: () => ({ themeAppearance: "dark" }),
}));
vi.mock("../settings/components/SettingsScreen", () => ({
  SettingsScreen: ({
    actions,
    children,
  }: {
    readonly actions?: ReadonlyArray<{
      readonly accessibilityLabel: string;
      readonly disabled: boolean;
      readonly onPress: () => void;
    }>;
    readonly children: ReactNode;
  }) => (
    <>
      {actions?.map((action) => (
        <button key={action.accessibilityLabel} disabled={action.disabled} onClick={action.onPress}>
          {action.accessibilityLabel}
        </button>
      ))}
      {children}
    </>
  ),
}));
vi.mock("../settings/settings-navigation", () => ({
  leaveSettingsPage: harness.leaveSettingsPage,
  openSettings: vi.fn(),
}));
vi.mock("../layout/workspace/workspace-selection-store", () => ({
  workspaceHasColumns: () => false,
}));
vi.mock("../cloud/publicConfig", () => ({ hasCloudPublicConfig: () => harness.cloudConfigured }));
vi.mock("../layout/account-presentation", () => ({ openAccount: vi.fn() }));
vi.mock("./CloudEnvironmentRows", () => ({ CloudEnvironmentRows: () => null }));
vi.mock("./environmentSections", () => ({
  splitEnvironmentSections: () => ({ connectedCloudEnvironments: [] }),
}));
vi.mock("./devAutoConnect", () => ({
  autoConnectReport: () => ({ connecting: false, error: null }),
  devAutoConnectAttemptAtom: {},
  pairingLinksAllowed: () => __DEV__,
}));
vi.mock("../../state/use-remote-environment-registry", () => ({
  setPendingConnectionError: (message: string | null) => {
    harness.pendingConnectionError = message;
  },
  useRemoteConnections: () => ({
    connectionPairingUrl: "",
    connectedEnvironments: [],
    pairingConnectionError: harness.pendingConnectionError,
    onChangeConnectionPairingUrl: vi.fn(),
    onConnectPress: harness.connectPress,
    onSetEnvironmentEnabled: vi.fn(),
    onRemoveEnvironmentPress: vi.fn(),
  }),
}));

import { openSettings } from "../settings/settings-navigation";
import { ConnectionsNewRouteScreen } from "./ConnectionsNewRouteScreen";

const gatewayTitle = "Sign in with Cloudflare Access";
const signIn = vi.fn(
  async (
    _url: string,
    _approveCode: unknown,
    pair: (origin: string, credential: string) => Promise<unknown>,
  ) => pair("https://gateway.example.test", "fixture"),
);
const gateway = {
  id: "fixture",
  supports: () => true,
  signIn,
  messages: {
    title: gatewayTitle,
    code: () => "Confirmation code",
    error: "Could not sign in.",
  },
};

let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("__DEV__", false);
  harness.pendingConnectionError = null;
  harness.cloudConfigured = false;
  harness.android = false;
  harness.certificates.clear();
  harness.chooseCertificate.mockClear();
  harness.forgetCertificate.mockClear();
  harness.available.mockReset().mockReturnValue([]);
  harness.probe.mockReset().mockResolvedValue(null);
  harness.session.mockReset();
  harness.connectPress.mockReset().mockResolvedValue({ ok: true, error: null });
  signIn.mockClear();
  vi.mocked(openSettings).mockClear();
  container = document.createElement("div");
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  vi.unstubAllGlobals();
});

function render(params?: ComponentProps<typeof ConnectionsNewRouteScreen>["route"]["params"]) {
  act(() => root.render(<ConnectionsNewRouteScreen route={{ params }} />));
}
function button(label: string) {
  const match = [...container.querySelectorAll("button")].find((item) =>
    item.textContent?.startsWith(label),
  );
  expect(match).toBeDefined();
  return match!;
}
function field(label: string) {
  return container.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`);
}
function enter(label: string, value: string) {
  const input = field(label)!;
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
async function press(label: string) {
  await act(async () => button(label).click());
}

it("does not show another feature's error as a pairing failure", () => {
  harness.pendingConnectionError = "Could not send the message.";
  render();
  expect(container.textContent).not.toContain("Could not send the message.");
  expect(container.textContent).toContain("For machines on your local network or tailnet.");
  expect(harness.pendingConnectionError).toBe("Could not send the message.");
});

it("opens the code form directly when no provider is supported", () => {
  render();
  expect(field("Code")).not.toBeNull();
  expect(container.textContent).not.toContain(gatewayTitle);
  expect(container.textContent).not.toContain("Pairing code or QR code");
});

it("splits a pasted pairing link and preserves the code during address edits", () => {
  render();
  enter("Address", "  http://127.0.0.1:3773/pair#token=test-pairing-code\n");
  expect(field("Address")?.value).toBe("http://127.0.0.1:3773");
  expect(field("Code")?.value).toBe("test-pairing-code");

  enter("Code", "replacement-code");
  for (const value of ["", "127.0.0.1:3774", "http://127.0.0.1:3774/"]) {
    enter("Address", value);
    expect(field("Address")?.value).toBe(value);
    expect(field("Code")?.value).toBe("replacement-code");
  }
  enter("Code", "https://host.example.ts.net:8443/pair#token=other-pairing-code");
  expect(field("Address")?.value).toBe("https://host.example.ts.net:8443");
  expect(field("Code")?.value).toBe("other-pairing-code");
});

it.each([Number.MAX_SAFE_INTEGER, 0])(
  "always signs in through the selected gateway when a grant is stored with expiry %s",
  async (expiresAt) => {
    harness.available.mockReturnValue([gateway]);
    harness.session.mockResolvedValue({ gateway, expiresAt });
    render();
    expect(field("Address")).toBeNull();

    await press(gatewayTitle);
    expect(field("Code")).toBeNull();
    enter("Address", "gateway.example.test");
    await press(gatewayTitle);
    expect(signIn).toHaveBeenCalledOnce();
    expect(signIn).toHaveBeenCalledWith(
      "https://gateway.example.test",
      expect.any(Function),
      expect.any(Function),
    );
    expect(harness.probe).not.toHaveBeenCalled();
    expect(harness.session).not.toHaveBeenCalled();
    expect(harness.connectPress).toHaveBeenCalledWith(
      "https://gateway.example.test/#token=fixture",
      undefined,
    );
    expect(openSettings).toHaveBeenCalledWith(expect.anything(), "SettingsEnvironments");
  },
);

it("gives a clear error for HTTP in the gateway form", async () => {
  harness.available.mockReturnValue([gateway]);
  render();
  await press(gatewayTitle);
  enter("Address", "http://gateway.example.test");
  await press(gatewayTitle);
  expect(container.textContent).toContain("Enter a valid HTTPS address");
  expect(signIn).not.toHaveBeenCalled();
});

it("offers the detected gateway without opening a browser and preserves the route and address", async () => {
  harness.available.mockReturnValue([gateway]);
  harness.probe.mockResolvedValue(gateway);
  const routeFor = "fixture-environment" as EnvironmentId;
  render({ routeFor });
  await press("Pairing code or QR code");
  enter("Address", "gateway.example.test");
  expect(button("Add environment").disabled).toBe(true);
  await press("Add environment");
  expect(harness.probe).not.toHaveBeenCalled();

  enter("Code", "manual-code");
  await press("Add environment");
  expect(harness.probe).toHaveBeenCalledWith("https://gateway.example.test/#token=manual-code");
  expect(container.textContent).toContain("This address requires gateway sign-in.");
  expect(signIn).not.toHaveBeenCalled();
  expect(harness.connectPress).not.toHaveBeenCalled();

  await press(gatewayTitle);
  expect(field("Address")?.value).toBe("gateway.example.test");
  expect(signIn).not.toHaveBeenCalled();
  await press(gatewayTitle);
  expect(harness.connectPress).toHaveBeenCalledWith(
    "https://gateway.example.test/#token=fixture",
    routeFor,
  );
});

it("passes a pairing code through the normal pairing flow when the gateway accepts a stored grant", async () => {
  harness.available.mockReturnValue([gateway]);
  harness.session.mockResolvedValue({ gateway, expiresAt: Number.MAX_SAFE_INTEGER });
  // An authenticated probe sees the pairing server rather than a gateway challenge.
  harness.probe.mockResolvedValue(null);
  render();
  await press("Pairing code or QR code");
  enter("Address", "https://gateway.example.test");
  enter("Code", "manual-code");
  await press("Add environment");
  expect(signIn).not.toHaveBeenCalled();
  expect(harness.connectPress).toHaveBeenCalledWith(
    "https://gateway.example.test/#token=manual-code",
    undefined,
  );
});

it("enrolls and removes a client certificate explicitly for the entered HTTPS origin", async () => {
  harness.android = true;
  harness.connectPress.mockResolvedValue({ ok: false, error: "Pairing refused" });
  render();
  enter("Address", "http://gateway.example.test:8443");
  expect(container.textContent).not.toContain("Choose client certificate");
  enter("Address", "https://gateway.example.test:8443");
  enter("Code", "manual-code");
  await press("Add environment");
  expect(harness.chooseCertificate).not.toHaveBeenCalled();

  await press("Choose client certificate");
  expect(harness.chooseCertificate).toHaveBeenLastCalledWith(
    "https://gateway.example.test:8443",
    true,
  );
  expect(button("Change client certificate")).toBeDefined();
  enter("Address", "https://gateway.example.test");
  expect(button("Choose client certificate")).toBeDefined();
  enter("Address", "https://gateway.example.test:8443");
  await press("Remove client certificate");
  expect(harness.forgetCertificate).toHaveBeenCalledWith("https://gateway.example.test:8443");
  expect(button("Choose client certificate")).toBeDefined();
});

it("opens a pairing link directly in the code form and keeps production prefill gated", () => {
  harness.available.mockReturnValue([gateway]);
  render({ pairingUrl: "https://remote.example.test/#token=fixture" });
  expect(field("Code")?.value).toBe("");
  expect(container.textContent).not.toContain(gatewayTitle);

  vi.stubGlobal("__DEV__", true);
  render({ pairingUrl: "https://remote.example.test/#token=fixture-2" });
  expect(field("Address")?.value).toBe("https://remote.example.test");
  expect(field("Code")?.value).toBe("fixture-2");
});

it.each([{ mode: "pairing" }, { pairingUrl: "https://remote.example.test/#token=fixture" }])(
  "keeps the other connection methods reachable from a linked code form: %o",
  async (params) => {
    harness.cloudConfigured = true;
    render(params);
    expect(field("Code")).not.toBeNull();
    await press("Change connection method");
    await press("T3 Connect");
    expect(container.textContent).toContain("Sign in to T3 Connect");
  },
);

it("offers T3 Connect when the public cloud configuration is available", async () => {
  harness.cloudConfigured = true;
  render();
  expect(field("Code")).toBeNull();
  await press("T3 Connect");
  expect(container.textContent).toContain("Sign in to T3 Connect");
  expect(field("Code")).toBeNull();
});
