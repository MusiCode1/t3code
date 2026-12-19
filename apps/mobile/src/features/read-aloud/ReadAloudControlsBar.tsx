import type { ScopedThreadRef } from "@t3tools/contracts";
import { useGT } from "gt-react-native";
import { useSyncExternalStore } from "react";
import { View, type LayoutChangeEvent } from "react-native";

import { AppText } from "../../components/ui/AppText";
import { IconButton } from "../../components/ui/IconButton";
import {
  readAloudEnabled,
  sameReadAloudThread,
  type ReadAloudThreadControls,
} from "./readAloudThreadControls";

export function ReadAloudControlsBar(props: {
  readonly controls: ReadAloudThreadControls;
  readonly thread: ScopedThreadRef;
  readonly canOperate: boolean;
  readonly onLayout?: (event: LayoutChangeEvent) => void;
}) {
  const snapshot = useSyncExternalStore(props.controls.subscribe, props.controls.getSnapshot);
  return (
    <View onLayout={props.onLayout}>
      {snapshot && sameReadAloudThread(snapshot.ref, props.thread) ? (
        <ReadAloudControls view={snapshot} canOperate={props.canOperate} />
      ) : null}
    </View>
  );
}

function ReadAloudControls(props: {
  readonly view: NonNullable<ReturnType<ReadAloudThreadControls["getSnapshot"]>>;
  readonly canOperate: boolean;
}) {
  const gt = useGT();
  const { view, canOperate } = props;
  const { state } = view;
  const { kind } = state.controller;
  const enabled = readAloudEnabled(state);
  const playback = state.playback;
  const pause = enabled && playback?.requested === true;
  const centerAction = enabled ? (pause ? "pause" : "play") : "toggle";
  const failure = state.failure;
  const status =
    failure === "authorization"
      ? gt`Reconnect with permission to use read aloud.`
      : failure === "configuration"
        ? gt`Configure read aloud in Settings → Voice.`
        : failure === "rejected-key"
          ? gt`The read-aloud API key was rejected. Check Settings → Voice.`
          : failure === "recording"
            ? gt`Read aloud stopped for recording.`
            : failure === "timeout"
              ? gt`Read aloud timed out. Turn it on to try again.`
              : failure === "input"
                ? gt`This text could not be read aloud.`
                : failure === "rate-limited"
                  ? gt`Read aloud reached the request limit. Turn it on to try again.`
                  : failure !== null
                    ? gt`Read aloud failed. Turn it on to try again.`
                    : kind === "unavailable"
                      ? state.controller.reason === "configuration"
                        ? gt`Configure read aloud in Settings → Voice.`
                        : state.controller.reason === "scope"
                          ? gt`This connection cannot use read aloud.`
                          : state.controller.reason === "capability"
                            ? gt`Update the environment to use read aloud.`
                            : gt`Read aloud is unavailable for this thread.`
                      : kind === "error"
                        ? gt`Read aloud could not start. Turn it on to try again.`
                        : kind === "starting" || kind === "pending"
                          ? gt`Preparing read aloud…`
                          : kind === "active"
                            ? state.playback?.rateLimited
                              ? gt`Read aloud is waiting for the request limit.`
                              : state.playback && !state.playback.requested
                                ? gt`Read aloud paused`
                                : state.playback?.waiting
                                  ? gt`Read aloud is waiting for the next segment.`
                                  : gt`Read aloud is on for new replies.`
                            : gt`Read aloud is off.`;

  return (
    <View className="shrink-0 flex-row flex-wrap items-center justify-between gap-x-2 border-t border-border-subtle bg-header px-3">
      <View className="flex-row flex-wrap items-center" style={{ direction: "ltr" }}>
        <IconButton
          accessibilityLabel={gt`Previous read-aloud segment`}
          icon="arrow.left"
          disabled={!canOperate || !playback?.previous}
          onPress={() => view.invoke("previous")}
        />
        <IconButton
          accessibilityLabel={
            enabled
              ? pause
                ? gt`Pause read aloud`
                : gt`Resume read aloud`
              : gt`Turn on read aloud`
          }
          icon={pause ? "pause" : "play"}
          variant="tonal"
          disabled={!canOperate || (enabled && !playback)}
          onPress={() => view.invoke(centerAction)}
        />
        <IconButton
          accessibilityLabel={gt`Next read-aloud segment`}
          icon="arrow.right"
          disabled={!canOperate || !playback?.next}
          onPress={() => view.invoke("next")}
        />
      </View>
      <AppText
        accessibilityLiveRegion="polite"
        className="min-w-24 flex-1 py-1 text-sm text-foreground-muted"
      >
        {status}
      </AppText>
    </View>
  );
}
