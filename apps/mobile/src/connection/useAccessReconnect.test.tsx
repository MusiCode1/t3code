import {
  BearerConnectionProfile,
  BearerConnectionTarget,
  connectionCatalogDisplayUrl,
  connectionRoutes,
  entryWithRoutes,
  mergeLearnedRoutes,
  type ConnectionCatalogEntry,
} from "@t3tools/client-runtime/connection";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as Option from "effect/Option";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

const fixture = vi.hoisted(() => ({
  forgetCertificate: vi.fn(async (_origin: string) => {}),
  grants: new Map<string, number>(),
  signIn: vi.fn(),
  fetch: vi.fn(),
}));

// oxlint-disable-next-line t3code/no-mock-soup-in-tests -- The fixture replaces native sign-in and secure storage while exercising the gateway registry.
vi.mock("../lib/gateway", async () => {
  // fork(gateway-auth): exercise the real gateway registry with test credentials.
  const { createGatewayRegistry } = await import("@t3tools/gateway-auth-core/client/registry");
  const gatewayAuth = createGatewayRegistry(
    [
      {
        id: "test-gateway",
        isAvailable: () => true,
        supports: () => true,
        detect: () => false,
        signIn: fixture.signIn,
        headers: () => ({}),
        cookies: async () => false,
        expiry: async (url) => fixture.grants.get(url) ?? null,
        forget: async (url) => {
          fixture.grants.delete(url);
        },
        isCallback: () => false,
        messages: { title: "", code: () => "", error: "" },
      },
    ],
    fixture.fetch,
  );
  return {
    gatewayAuth,
    forgetClientCertificate: fixture.forgetCertificate,
    hasClientCertificateBinding: () => false,
    probeGatewayTransport: gatewayAuth.probe,
  };
});

import {
  forgetEnvironmentGateways,
  forgetRemovedGatewayCertificates,
  preparedGatewayUrl,
  reconnectEnvironmentGateway,
} from "./gateway/environment";
import { useAccessReconnect } from "./useAccessReconnect";

const now = 1_800_000_000_000;
const gatewayUrl = "https://gateway.example.test";
const learnedUrl = "http://100.101.102.103:3773/";
const target = new BearerConnectionTarget({
  environmentId: EnvironmentId.make("gateway-environment"),
  label: "Gateway environment",
  connectionId: "public-gateway",
});
const originalEntry: ConnectionCatalogEntry = {
  target,
  profile: Option.some(
    new BearerConnectionProfile({
      connectionId: target.connectionId,
      environmentId: target.environmentId,
      label: target.label,
      httpBaseUrl: gatewayUrl,
      wsBaseUrl: "wss://gateway.example.test",
    }),
  ),
  enabled: true,
};

function entryWithTailnetRoute() {
  const routes = mergeLearnedRoutes({
    entry: originalEntry,
    activeRoute: connectionRoutes(originalEntry)[0]!,
    reported: [{ kind: "tailnet", httpBaseUrl: learnedUrl }],
    allowInsecure: true,
  });
  if (!routes) throw new Error("Missing learned route");
  const entry = entryWithRoutes(originalEntry, routes);
  expect(connectionCatalogDisplayUrl(entry)).toBe(learnedUrl);
  return entry;
}

function Row({
  entry,
  connected,
  connectedUrl,
}: {
  readonly entry: ConnectionCatalogEntry;
  readonly connected: boolean;
  readonly connectedUrl: string | null;
}) {
  const gateway = useAccessReconnect(entry, connected, connectedUrl, false);
  return (
    <>
      <span>{gateway?.url ?? connectionCatalogDisplayUrl(entry)}</span>
      {gateway?.required ? <button>Reconnect environment</button> : null}
    </>
  );
}

async function renderRow(
  entry: ConnectionCatalogEntry,
  connected: boolean,
  connectedUrl: string | null,
) {
  const container = document.createElement("div");
  const root = createRoot(container);
  await act(async () =>
    root.render(<Row entry={entry} connected={connected} connectedUrl={connectedUrl} />),
  );
  return {
    container,
    unmount: () => act(() => root.unmount()),
  };
}

const reconnectHandlers = () => ({
  approveCode: vi.fn(async () => true),
  pair: vi.fn(async () => true),
  onSignInError: vi.fn(),
});

describe("gateway access across saved routes", () => {
  beforeEach(() => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    vi.setSystemTime(now);
    fixture.grants.set(gatewayUrl, now - 1);
    fixture.signIn.mockResolvedValue(null);
  });

  afterEach(() => {
    fixture.grants.clear();
    fixture.signIn.mockReset();
    fixture.fetch.mockReset();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("shows reconnection and signs in at the public route when no connection is prepared", async () => {
    const entry = entryWithTailnetRoute();
    const connectedUrl = preparedGatewayUrl(Option.none());
    const row = await renderRow(entry, false, connectedUrl);
    try {
      expect(row.container.querySelector("span")?.textContent).toBe(gatewayUrl);
      expect(row.container.querySelector("button")?.textContent).toBe("Reconnect environment");
      expect(
        await reconnectEnvironmentGateway(
          { entry, connected: false, connectedUrl },
          reconnectHandlers(),
        ),
      ).toBe(true);
      expect(fixture.signIn).toHaveBeenCalledWith(
        gatewayUrl,
        expect.any(Function),
        expect.any(Function),
      );
      expect(fixture.fetch).not.toHaveBeenCalled();
    } finally {
      row.unmount();
    }
  });

  it("removes the expired grant on the alternate public route", async () => {
    await forgetEnvironmentGateways(entryWithTailnetRoute(), []);
    expect(fixture.grants.has(gatewayUrl)).toBe(false);
  });

  it("keeps the certificate while another saved route uses its origin", async () => {
    fixture.forgetCertificate.mockClear();
    await forgetRemovedGatewayCertificates([originalEntry], [entryWithTailnetRoute()]);
    expect(fixture.forgetCertificate).not.toHaveBeenCalled();

    await forgetRemovedGatewayCertificates([originalEntry], []);
    expect(fixture.forgetCertificate).toHaveBeenCalledExactlyOnceWith(gatewayUrl);
  });

  it("cleans up every removed origin, including a different HTTPS port", async () => {
    fixture.forgetCertificate.mockClear();
    const alternateTarget = new BearerConnectionTarget({
      environmentId: target.environmentId,
      label: target.label,
      connectionId: "alternate-gateway",
    });
    const before = entryWithRoutes(originalEntry, [
      ...connectionRoutes(originalEntry),
      {
        target: alternateTarget,
        profile: Option.some(
          new BearerConnectionProfile({
            connectionId: alternateTarget.connectionId,
            environmentId: alternateTarget.environmentId,
            label: alternateTarget.label,
            httpBaseUrl: `${gatewayUrl}:8443`,
            wsBaseUrl: "wss://gateway.example.test:8443",
          }),
        ),
      },
    ]);

    await forgetRemovedGatewayCertificates([before, originalEntry], []);

    expect(fixture.forgetCertificate.mock.calls.flat()).toEqual([gatewayUrl, `${gatewayUrl}:8443`]);
  });

  it("keeps the gateway URL visible while a working direct connection needs no sign-in", async () => {
    const entry = entryWithTailnetRoute();
    const row = await renderRow(entry, true, learnedUrl);
    try {
      expect(row.container.querySelector("span")?.textContent).toBe(gatewayUrl);
      expect(row.container.querySelector("button")).toBeNull();
      expect(
        await reconnectEnvironmentGateway(
          { entry, connected: true, connectedUrl: learnedUrl },
          reconnectHandlers(),
        ),
      ).toBe(false);
      expect(fixture.signIn).not.toHaveBeenCalled();
      expect(fixture.fetch).not.toHaveBeenCalled();
    } finally {
      row.unmount();
    }
  });

  it("keeps the catalog address and ordinary retry for an environment without a gateway grant", async () => {
    fixture.grants.clear();
    const entry = entryWithTailnetRoute();
    const row = await renderRow(entry, false, null);
    try {
      expect(row.container.querySelector("span")?.textContent).toBe(learnedUrl);
      expect(row.container.querySelector("button")).toBeNull();
      expect(
        await reconnectEnvironmentGateway(
          { entry, connected: false, connectedUrl: null },
          reconnectHandlers(),
        ),
      ).toBe(false);
      expect(fixture.signIn).not.toHaveBeenCalled();
    } finally {
      row.unmount();
    }
  });
});
