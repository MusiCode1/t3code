import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  BUILT_IN_BROWSER_PROFILES,
  REMOTE_BROWSER_PROFILE,
  type BrowserProfile,
} from "@t3tools/contracts/browserProfile";
import type { ExecutionEnvironmentCapabilities } from "@t3tools/contracts/environment";
import type { PreviewOpenInput } from "@t3tools/contracts/preview";

type RemoteBrowserCapabilities = Pick<
  ExecutionEnvironmentCapabilities,
  "remoteBrowserOnly" | "remoteBrowserTabs" | "remoteBrowserProfile"
>;
type RemoteTabAction = "default" | "incognito" | "attach";
type RemoteTabChoice = { readonly profileId: string } | { readonly remoteTabRef: string };

function isRemoteProfile(profileId: string | undefined) {
  return profileId === REMOTE_BROWSER_PROFILE.id;
}

export const remotePreviewPolicy = {
  menu(
    capabilities: RemoteBrowserCapabilities | undefined,
    canList: boolean,
    currentProfile: string | undefined,
  ) {
    const remoteOnly = capabilities?.remoteBrowserOnly === true;
    const actions: RemoteTabAction[] = [];
    if (canList && remoteOnly) actions.push("default", "incognito");
    if (canList && capabilities?.remoteBrowserTabs) actions.push("attach");
    return {
      actions,
      canMove: !remoteOnly,
      canClearSiteData: !remoteOnly && !isRemoteProfile(currentProfile),
      profileName: isRemoteProfile(currentProfile) ? REMOTE_BROWSER_PROFILE.name : undefined,
    };
  },
  profiles(
    capabilities: RemoteBrowserCapabilities | undefined,
    configuredProfiles: ReadonlyArray<BrowserProfile>,
  ) {
    if (capabilities?.remoteBrowserOnly) return BUILT_IN_BROWSER_PROFILES;
    const localProfiles = configuredProfiles.filter((profile) => !isRemoteProfile(profile.id));
    return capabilities?.remoteBrowserProfile
      ? [...localProfiles, REMOTE_BROWSER_PROFILE]
      : localProfiles;
  },
  isRemoteProfile,
  openInput(threadId: ThreadId, choice: RemoteTabChoice): PreviewOpenInput {
    return { threadId, runtime: "server", ...choice };
  },
};
