import * as Schema from "effect/Schema";
import { describe, expect, it } from "vite-plus/test";

import { ExecutionEnvironmentDescriptor } from "./environment.ts";
import { realtimeVoiceTransport } from "./voice.ts";

const decodeDescriptor = Schema.decodeUnknownSync(ExecutionEnvironmentDescriptor);

const descriptor = {
  environmentId: "environment-1",
  label: "Local",
  platform: { os: "darwin", arch: "arm64" },
  serverVersion: "0.0.32",
  capabilities: { repositoryIdentity: true },
} as const;

describe("ExecutionEnvironmentDescriptor", () => {
  it("decodes old, recognized and future manual installation descriptors", () => {
    expect(decodeDescriptor(descriptor).capabilities.serverInstallation).toBeUndefined();
    for (const installation of [
      { kind: "npx" },
      { kind: "npm-global", prefix: "/opt/node" },
      { kind: "t3-launcher", launcher: "/opt/bin/t3", baseDir: "/data/t3" },
    ]) {
      expect(
        decodeDescriptor({
          ...descriptor,
          capabilities: { ...descriptor.capabilities, serverInstallation: installation },
        }).capabilities.serverInstallation,
      ).toEqual(installation);
    }
    const spaced = { kind: "t3-launcher", launcher: "/opt/bin/t3 ", baseDir: " /data/t3 " };
    expect(
      decodeDescriptor({
        ...descriptor,
        capabilities: { ...descriptor.capabilities, serverInstallation: spaced },
      }).capabilities.serverInstallation,
    ).toEqual(spaced);
    for (const installation of [
      { kind: "future-manager" },
      { kind: "npm-global" },
      { kind: "t3-launcher", launcher: "t3" },
    ]) {
      expect(
        decodeDescriptor({
          ...descriptor,
          capabilities: { ...descriptor.capabilities, serverInstallation: installation },
        }).capabilities.serverInstallation,
      ).toBeUndefined();
    }
  });
});

// fork(realtime-voice)
describe("realtimeVoiceTransport", () => {
  const read = (capabilities: object, driver: string) =>
    realtimeVoiceTransport(
      decodeDescriptor({
        ...descriptor,
        capabilities: { ...descriptor.capabilities, ...capabilities },
      }).capabilities,
      driver,
    );

  it("keeps Codex Live on servers that only send the older flag", () => {
    expect(read({ codexRealtimeVoice: true }, "codex")).toBe("webrtc");
    expect(read({ codexRealtimeVoice: true }, "antigravity")).toBeUndefined();
    expect(read({}, "codex")).toBeUndefined();
  });

  it("reads each driver's transport and ignores ones this client does not know", () => {
    const realtimeVoice = { codex: "webrtc", antigravity: "pcm", other: "carrier-pigeon" };
    expect(read({ realtimeVoice }, "codex")).toBe("webrtc");
    expect(read({ realtimeVoice }, "antigravity")).toBe("pcm");
    expect(read({ realtimeVoice }, "other")).toBeUndefined();
  });
});
