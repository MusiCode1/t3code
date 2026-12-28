import { CodexRealtimeVoicePane } from "../threads/CodexRealtimeVoicePane";
import { AndroidThreadVoiceControls } from "./AndroidThreadVoiceControls";
import type { VoiceMode } from "./AndroidThreadVoiceControls";
import { startNewVoiceThreadInProject } from "./assistant/createAssistantThread";
import type { VoiceDispatchContext } from "@t3tools/client-runtime/voice-controls/voiceControls";
import { resolveLiveVoiceTransport } from "@t3tools/client-runtime/voice-controls/voiceCall";
import { hasAndroidPcmVoice } from "./io/androidPcmVoice";

import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { ServerConfig } from "@t3tools/contracts/server";
import type {
  PendingApproval,
  PendingUserInput,
} from "@t3tools/client-runtime/work-log/thread-feed";
import type { ThreadVoiceControlsOptions } from "./threadVoiceControlsOptions";
import { useState } from "react";
import { Platform, type LayoutChangeEvent } from "react-native";
import { useSharedValue } from "react-native-reanimated";

export function useThreadVoiceLayout(hasReadAloudControls: boolean, availableHeight: number) {
  const readAloudControlsHeight = useSharedValue(0);
  const [voiceMode, setVoiceMode] = useState<VoiceMode>("write");
  const voiceComposerHidden = hasReadAloudControls && voiceMode !== "write";
  const [readAloudBarHeight, setReadAloudBarHeight] = useState(0);

  return {
    hasReadAloudControls,
    voiceComposerHidden,
    readAloudControlsHeight,
    composerMaxHeight: hasReadAloudControls ? availableHeight - readAloudBarHeight : undefined,
    setVoiceMode,
    onLayout(event: LayoutChangeEvent) {
      const height = event.nativeEvent.layout.height;
      readAloudControlsHeight.set(height);
      setReadAloudBarHeight((current) => (Math.abs(current - height) < 1 ? current : height));
    },
  };
}

/** The conversation screen imports this slot, so its props are described here, not imported. */
interface VoiceScreenProps extends VoiceDispatchContext {
  readonly environmentId: EnvironmentId;
  readonly serverConfig: ServerConfig | null;
  readonly selectedThread: ThreadVoiceControlsOptions["thread"];
  readonly selectedThreadDetailRef: ScopedThreadRef | null;
  readonly selectedThreadFeed?: ThreadVoiceControlsOptions["feed"];
  readonly selectedThreadQueueCount: number;
  readonly activeWorkStartedAt: string | null;
  readonly canOperateThread: boolean;
  readonly connectionStateLabel: string;
  readonly activePendingApproval: PendingApproval | null;
  readonly activePendingUserInput: PendingUserInput | null;
  readonly queuedRunEdit: object | null;
  readonly missingWorkspace?: object | null | undefined;
}

interface VoiceScreen {
  readonly screen: VoiceScreenProps;
  readonly driver: string | undefined;
}

function transport(props: VoiceScreenProps, driver: string | undefined) {
  return resolveLiveVoiceTransport(
    props.serverConfig?.environment.capabilities ?? {},
    driver ?? "",
    hasAndroidPcmVoice,
  );
}

export function ThreadVoiceFallback({ screen: props, driver }: VoiceScreen) {
  if (Platform.OS !== "android" || transport(props, driver) !== "webrtc") return null;
  return (
    <CodexRealtimeVoicePane
      environmentId={props.environmentId}
      threadId={props.selectedThread.id}
      approvalPending={Boolean(props.activePendingApproval || props.activePendingUserInput)}
    />
  );
}

export function ThreadVoiceSlot({
  screen: props,
  driver,
  layout,
  dismissKeyboard,
  bottomInset,
}: VoiceScreen & {
  readonly layout: ReturnType<typeof useThreadVoiceLayout>;
  readonly dismissKeyboard: () => void;
  readonly bottomInset: number;
}) {
  if (!layout.hasReadAloudControls || !props.selectedThreadDetailRef) return null;
  const liveTransport = transport(props, driver);
  const voiceBlocked = Boolean(
    props.activePendingApproval ||
    props.activePendingUserInput ||
    props.queuedRunEdit ||
    props.missingWorkspace,
  );

  return (
    <AndroidThreadVoiceControls
      phoneAssistant={props.serverConfig?.environment.capabilities.phoneAssistant === true}
      phoneControl={props.serverConfig?.environment.capabilities.phoneControl === true}
      key={`${props.selectedThreadDetailRef.environmentId}:${props.selectedThreadDetailRef.threadId}`}
      thread={props.selectedThread}
      threadRef={props.selectedThreadDetailRef}
      feed={props.selectedThreadFeed}
      activeWorkStartedAt={props.activeWorkStartedAt}
      windowsDrivePaths={props.serverConfig?.environment.capabilities.windowsDrivePaths}
      canOperate={props.canOperateThread}
      canRead={
        props.serverConfig?.environment.capabilities.cloudVoiceSynthesis === true &&
        props.serverConfig.runDispatchProvenance === true
      }
      liveTransport={liveTransport}
      connected={props.connectionStateLabel === "connected"}
      pendingRequest={Boolean(props.activePendingApproval || props.activePendingUserInput)}
      pendingRequestLabel={
        props.activePendingApproval?.detail ?? props.activePendingUserInput?.questions[0]?.question
      }
      onStartNewThread={() => {
        void startNewVoiceThreadInProject({
          environmentId: props.selectedThread.environmentId,
          projectId: props.selectedThread.projectId,
          currentThreadId: props.selectedThread.id,
        });
      }}
      blocked={voiceBlocked}
      liveBlocked={voiceBlocked || props.activeThreadBusy || props.selectedThreadQueueCount > 0}
      activeThreadBusy={props.activeThreadBusy}
      setupRunning={props.setupRunning}
      canSteerActiveTurn={props.canSteerActiveTurn}
      followUpBehavior={props.followUpBehavior}
      onModeChange={layout.setVoiceMode}
      dismissKeyboard={dismissKeyboard}
      bottomInset={bottomInset}
      onLayout={layout.onLayout}
    />
  );
}
