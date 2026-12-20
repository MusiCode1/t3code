// oxlint-disable-next-line effecttsgo/node-builtin-import -- These tests read public synthetic PEM fixtures.
import { readFileSync } from "node:fs";
// oxlint-disable-next-line effecttsgo/node-builtin-import -- Resolve fixture paths for the production policy loader on every platform.
import { fileURLToPath } from "node:url";
import type { Certificate, Event } from "electron";
import { describe, expect, it, vi } from "vite-plus/test";

import { createClientCertificatePolicy } from "./clientCertificate.ts";

const origin = "https://gateway.example.test";
const fixtureTime = Date.parse("2027-01-01T00:00:00Z");
const fixturePath = (name: string) =>
  fileURLToPath(new URL(`./testFixtures/${name}.pem`, import.meta.url));

function certificate(name: string, issuerCert?: Certificate): Certificate {
  return {
    data: readFileSync(fixturePath(name), "utf8"),
    fingerprint: name,
    issuerName: "Gateway Fixture CA",
    issuer: {
      commonName: "Gateway Fixture CA",
      organizations: [],
      organizationUnits: [],
      locality: "",
      state: "",
      country: "",
    },
    subjectName: name,
    subject: {
      commonName: name,
      organizations: [],
      organizationUnits: [],
      locality: "",
      state: "",
      country: "",
    },
    serialNumber: "01",
    validStart: fixtureTime / 1000 - 10,
    validExpiry: fixtureTime / 1000 + 10,
    ...(issuerCert === undefined ? {} : { issuerCert }),
  } as Certificate; // Electron can omit issuerCert on a leaf, despite its generated type.
}

function select(certificate: Certificate, hostAndPort = "gateway.example.test:443", ca = "root") {
  const preventDefault = vi.fn();
  const callback = vi.fn();
  const policy = createClientCertificatePolicy(JSON.stringify({ [origin]: fixturePath(ca) }));
  policy.listener(
    () => fixtureTime,
    () => false,
  )({ preventDefault } as unknown as Event, null, hostAndPort, [certificate], callback);
  expect(preventDefault).toHaveBeenCalledOnce();
  expect(callback).toHaveBeenCalledOnce();
  return callback.mock.calls[0]?.[0];
}

describe("desktop gateway client certificate policy", () => {
  it("uses a directly signed leaf when Electron omits issuerCert", () => {
    const leaf = certificate("direct");
    expect(select(leaf)).toBe(leaf);
  });

  it("verifies the supplied intermediate before selecting a leaf", () => {
    const leaf = certificate("indirect", certificate("intermediate"));
    expect(select(leaf)).toBe(leaf);
    expect(select(certificate("indirect"))).toBeUndefined();
  });

  it("rejects a matching issuer name with a different signature and a different port", () => {
    const leaf = certificate("direct");
    expect(select(leaf, "gateway.example.test:443", "same-subject-root")).toBeUndefined();
    expect(select(leaf, "gateway.example.test:8443")).toBeUndefined();
  });

  it("disables QUIC only when an issuer policy is configured", () => {
    const appendSwitch = vi.fn();
    createClientCertificatePolicy(undefined).configure({ appendSwitch });
    expect(appendSwitch).not.toHaveBeenCalled();
    createClientCertificatePolicy(JSON.stringify({ [origin]: fixturePath("root") })).configure({
      appendSwitch,
    });
    expect(appendSwitch).toHaveBeenCalledExactlyOnceWith("disable-quic");
  });
});
