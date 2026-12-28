import { ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  BUILT_IN_BROWSER_PROFILES,
  REMOTE_BROWSER_PROFILE,
} from "@t3tools/contracts/browserProfile";
import { describe, expect, it } from "vite-plus/test";

import { remotePreviewPolicy } from "./remotePreviewPolicy.ts";

describe("remote preview policy", () => {
  it("uses built-in server profiles and hides move and site data in a remote-only environment", () => {
    const capabilities = { remoteBrowserOnly: true, remoteBrowserTabs: true };
    expect(remotePreviewPolicy.profiles(capabilities, [REMOTE_BROWSER_PROFILE])).toEqual(
      BUILT_IN_BROWSER_PROFILES,
    );
    expect(remotePreviewPolicy.menu(capabilities, true, "default")).toMatchObject({
      actions: ["default", "incognito", "attach"],
      canMove: false,
      canClearSiteData: false,
    });
    expect(remotePreviewPolicy.menu(capabilities, false, "default").actions).toEqual([]);
  });

  it("advertises only the supported remote options alongside local profiles", () => {
    const profiles = [...BUILT_IN_BROWSER_PROFILES, REMOTE_BROWSER_PROFILE];
    expect(remotePreviewPolicy.profiles(undefined, profiles)).toEqual(BUILT_IN_BROWSER_PROFILES);
    expect(remotePreviewPolicy.profiles({ remoteBrowserProfile: true }, profiles)).toEqual(
      profiles,
    );
    expect(
      remotePreviewPolicy.menu({ remoteBrowserTabs: true }, true, REMOTE_BROWSER_PROFILE.id),
    ).toEqual({
      actions: ["attach"],
      canMove: true,
      canClearSiteData: false,
      profileName: REMOTE_BROWSER_PROFILE.name,
    });
  });

  it("uses a server tab for profile selection and attachment on native clients", () => {
    const threadId = ThreadId.make("thread");
    for (const choice of [
      { profileId: "default" },
      { profileId: "incognito" },
      { remoteTabRef: "available-tab" },
    ]) {
      expect(remotePreviewPolicy.openInput(threadId, choice)).toEqual({
        threadId,
        runtime: "server",
        ...choice,
      });
    }
  });
});
