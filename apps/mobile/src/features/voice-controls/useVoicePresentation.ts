import type { useThreadVoiceRecording } from "./useThreadVoiceRecording";
import {
  extractFeedVoiceContext,
  runningToolLabel,
} from "@t3tools/client-runtime/voice-controls/feed";
import { useGT, useMessages } from "gt-react-native";
import { messageFromError, resolveMarkedText } from "@t3tools/client-runtime/errors";
import { useUiLanguage } from "../../i18n";
import { useAppearancePreferences } from "../settings/appearance/AppearancePreferencesProvider";
import { useEnvironmentPresentation } from "../../state/presentation";
import type { useMessagePlayback } from "./useMessagePlayback";
import type { useReadAloudThreadSession } from "../read-aloud/useReadAloudThreadSession";
import type { useCodexRealtimeVoice } from "../threads/useCodexRealtimeVoice";
import {
  canSelectMode,
  resolveVoiceStarts,
  type VoiceControlState,
  formatLiveDuration,
} from "@t3tools/client-runtime/voice-controls/voiceControls";
import {
  androidVoiceOverlay,
  liveClockNow,
  type OverlaySnapshot,
  type OverlaySlot,
} from "./io/androidVoiceOverlay";
import { useAtomValue } from "@effect/atom-react";
import { resolveThreadListStatus } from "@t3tools/client-runtime/state/thread-list";
import * as Atom from "effect/reactivity/Atom";
import { useFormattingLocale } from "../../i18n/formattingLocale";
import { environmentThreadDetails } from "../../state/threads";
import type { useTimelineVisibleTurnItems } from "../../state/use-thread-detail";
import type { useThreadReadAloudSettings } from "../read-aloud/useThreadReadAloudSettings";
import type { usePcmRealtimeVoice } from "./usePcmRealtimeVoice";
import {
  isoToElapsedRealtimeMs,
  resolveVoiceDisplayState,
  resolveVoiceTransportRow,
} from "@t3tools/client-runtime/voice-controls/voiceState";
import type {
  VoiceDisplayKind,
  VoiceTransportSlot,
} from "@t3tools/client-runtime/voice-controls/voiceState";
import type { usePhoneShare } from "./io/sharePhone";

import type { ThreadVoiceControlsOptions } from "./threadVoiceControlsOptions";
const EMPTY_STREAMING_REPLY_ATOM = Atom.make<string | null>(null);

function workStartTime(iso: string | null | undefined) {
  return iso ? isoToElapsedRealtimeMs(iso, Date.now(), liveClockNow()) : undefined;
}

interface PresentationInput {
  readonly options: ThreadVoiceControlsOptions;
  readonly voiceState: VoiceControlState;
  readonly displayTitle: string;
  readonly projectTitle: string | undefined;
  readonly timelineItems: ReturnType<typeof useTimelineVisibleTurnItems>;
  readonly read: ReturnType<typeof useReadAloudThreadSession>["snapshot"];
  readonly message: ReturnType<typeof useMessagePlayback>;
  readonly readAloudVoice: ReturnType<typeof useThreadReadAloudSettings>;
  readonly live: ReturnType<typeof usePcmRealtimeVoice> | ReturnType<typeof useCodexRealtimeVoice>;
  readonly liveStartedAtMs: number | undefined;
  readonly isPcmLive: boolean;
  readonly overlayInputMode: "write" | "voice";
  readonly recording: ReturnType<typeof useThreadVoiceRecording>;
  readonly sendingText: boolean;
  readonly dictationAvailable: boolean;
  readonly phoneShare: ReturnType<typeof usePhoneShare>;
}

export function useVoicePresentation({
  options,
  voiceState,
  displayTitle,
  projectTitle,
  timelineItems,
  read,
  message,
  readAloudVoice,
  live,
  liveStartedAtMs,
  isPcmLive,
  overlayInputMode,
  recording,
  sendingText,
  dictationAvailable,
  phoneShare,
}: PresentationInput) {
  const { threadRef } = options;
  const { mode, floating, readEnabled: automatic } = voiceState;
  const readReady = read?.state.controller.kind === "active";
  const messageReading = message !== undefined;
  const playback = message?.playback ?? read?.state.playback;
  const {
    recordingPhase,
    delivery,
    failure,
    heldDelivery,
    savedRecording,
    savedPlaying,
    savedPlaybackProgress,
    lockedRecording,
    lastSentTranscript,
    sentAtMs,
    recordingStartedAtMs,
    canSendFollowUp,
  } = recording;
  const gt = useGT();
  const formattingLocale = useFormattingLocale();
  const { themeAppearance, themeMode } = useAppearancePreferences();
  const { direction } = useUiLanguage();
  const { presentation } = useEnvironmentPresentation(threadRef.environmentId);
  const resolveMessage = useMessages();
  // Unified display state & minimum 600ms hold on transcribing/sending
  const threadStatus = resolveThreadListStatus(options.thread);
  const readFailure =
    read?.state.failure && read.state.failure !== "recording" ? read.state.failure : null;
  const activeLiveCaption = live.captions.findLast((entry) => !entry.final)?.text;
  const liveSpeaking =
    live.phase === "connected" && !live.muted && Boolean(activeLiveCaption?.trim());
  const { canRecordNow, canStartLiveNow } = resolveVoiceStarts(voiceState);
  const effectiveDelivery = sendingText
    ? "sending"
    : (delivery ??
      (recordingPhase === "idle" && !failure && !savedRecording ? heldDelivery : null));
  const display = resolveVoiceDisplayState({
    mode,
    connected: options.connected,
    pendingRequest: options.pendingRequest,
    threadStatus,
    recordingPhase,
    delivery: effectiveDelivery,
    hasSavedRecording: Boolean(savedRecording),
    hasSendFailure: Boolean(failure),
    hasReadFailure: readFailure !== null,
    readEnabled: automatic,
    readReady,
    messageReading,
    playback: playback ?? undefined,
    canRecord: canRecordNow,
    dictationAvailable,
    livePhase: live.phase,
    liveMuted: live.muted,
    liveSpeaking,
  });

  const { latestUserPrompt, latestAssistantMessage, latestStreamingAssistantItemId } =
    extractFeedVoiceContext(options.feed, timelineItems);
  const liveStreamingReply = useAtomValue(
    floating &&
      overlayInputMode === "write" &&
      mode !== "live" &&
      latestStreamingAssistantItemId !== undefined
      ? environmentThreadDetails.assistantMessageTextAtom(threadRef, latestStreamingAssistantItemId)
      : EMPTY_STREAMING_REPLY_ATOM,
  );
  const replyPreviewText = liveStreamingReply?.trim()
    ? liveStreamingReply
    : latestAssistantMessage?.text;
  const canReplay = Boolean(latestAssistantMessage && readAloudVoice.settings.provider !== "off");
  const transport = resolveVoiceTransportRow({
    display,
    playback: playback ?? undefined,
    canReplay,
    savedPlaying,
    canStartLive: canStartLiveNow,
    liveConnected: live.phase === "connected",
    liveStopping: live.phase === "stopping",
    liveMuted: live.muted,
  });

  const failureText = () => {
    if (!failure) return undefined;
    switch (failure.kind) {
      case "held":
        return {
          offline: gt`Not connected. Send it when the connection returns.`,
          blocked: gt`The conversation is busy. Send it when the conversation is free.`,
          access: gt`This connection cannot send it.`,
        }[failure.reason];
      case "transcription": {
        const i18nMessage =
          failure.error instanceof Error ? messageFromError(failure.error).i18nMessage : undefined;
        return i18nMessage === undefined
          ? gt`Could not transcribe this recording.`
          : resolveMarkedText(i18nMessage, resolveMessage);
      }
      case "no-speech":
        return gt`No speech was detected.`;
      case "send":
        return gt`Voice message could not be sent`;
    }
  };

  const readFailureText = () => {
    if (!readFailure) return undefined;
    switch (readFailure) {
      case "rate-limited":
        return gt`Speech quota limit reached`;
      case "rejected-key":
      case "authorization":
        return gt`Speech provider key was rejected`;
      case "configuration":
        return gt`Check speech provider settings`;
      case "timeout":
        return gt`Speech request timed out`;
      case "audio":
        return gt`Could not play audio`;
      default:
        return undefined;
    }
  };

  const liveFailureText = () =>
    ({
      microphone: gt`Microphone unavailable`,
      signaling: gt`Voice setup failed`,
      connection: gt`Audio connection failed`,
      provider: isPcmLive ? gt`Voice connection closed` : gt`Codex voice connection closed`,
      unavailable: gt`Voice is unavailable for this thread`,
      "not-idle": isPcmLive
        ? gt`Wait for the agent to finish before starting voice`
        : gt`Wait for Codex to finish before starting voice`,
      "not-loaded": isPcmLive
        ? gt`Could not load this thread. Try starting voice again.`
        : gt`Codex could not load this thread. Try starting voice again.`,
      "already-started": gt`A voice call is already open for this thread`,
      "runtime-policy": isPcmLive
        ? gt`Live is unavailable in Supervised or Plan mode`
        : gt`Codex Live requires Approval required mode in this experiment`,
    })[live.failure ?? "signaling"];

  const statusWords: Record<VoiceDisplayKind, string> = {
    openingThread: gt`Opening conversation`,
    ready: gt`Ready`,
    openingMic: gt`One moment`,
    recording: gt`Recording`,
    saved: gt`Recording saved`,
    transcribing: gt`Transcribing`,
    sending: gt`Sending`,
    thinking: gt`Thinking`,
    preparingSpeech: gt`Preparing speech`,
    reading: gt`Reading aloud`,
    paused: gt`Paused`,
    needsYou: gt`Waiting for you`,
    sendFailed: gt`Not sent`,
    readFailed: gt`Could not read aloud`,
    agentFailed: gt`Stopped`,
    offline: gt`Offline`,
    liveReady: gt`Live voice`,
    liveConnecting: gt`Connecting`,
    liveListening: gt`Listening`,
    liveSpeaking: gt`Speaking`,
    liveMuted: gt`Muted`,
    liveFailed: gt`Could not connect`,
  };
  const statusWord = statusWords[display.kind];

  const toolLabel =
    display.kind === "thinking"
      ? runningToolLabel(
          options.feed,
          timelineItems,
          options.thread.latestRun?.runId,
          resolveMessage,
        )
      : undefined;
  const quotedPrompt = (text: string | undefined) => (text?.trim() ? `"${text.trim()}"` : "");
  const displayCaption = (() => {
    switch (display.kind) {
      case "openingThread":
        return projectTitle ?? options.thread.title;
      case "ready":
        return floating && overlayInputMode === "write" && mode !== "live"
          ? gt`Write a message`
          : gt`Tap red and speak`;
      case "openingMic":
        return gt`Opening microphone`;
      case "recording":
        return lockedRecording ? gt`Tap again to send` : gt`Stops and saves if you leave the app`;
      case "saved":
        return gt`Not sent yet`;
      case "transcribing":
        return gt`Saved until sent`;
      case "sending":
        return quotedPrompt(savedRecording?.transcript ?? lastSentTranscript) || gt`Sending…`;
      case "thinking":
        return (
          toolLabel ||
          quotedPrompt(latestUserPrompt ?? lastSentTranscript) ||
          gt`Working on your request`
        );
      case "preparingSpeech":
        return playback?.currentText ?? latestAssistantMessage?.text ?? gt`Preparing speech`;
      case "reading":
      case "paused":
        return playback?.currentText ?? "";
      case "needsYou":
        return options.pendingRequestLabel ?? gt`The agent needs your response`;
      case "sendFailed":
        return failureText() ?? gt`Voice message could not be sent`;
      case "readFailed":
        return readFailureText() ?? "";
      case "agentFailed":
        return gt`The agent stopped with an error`;
      case "offline":
        return gt`Reconnecting…`;
      case "liveReady":
        return isPcmLive ? gt`Start voice` : gt`Codex listens and replies by voice`;
      case "liveConnecting":
        return isPcmLive ? gt`Starting voice` : gt`Live call with Codex`;
      case "liveListening":
        return gt`You can speak`;
      case "liveSpeaking":
        return activeLiveCaption ?? gt`Speaking`;
      case "liveMuted":
        return gt`The agent cannot hear you`;
      case "liveFailed":
        return liveFailureText();
    }
  })();

  const disabledReasonLabel = (() => {
    switch (display.disabledReason) {
      case "openingThread":
        return gt`Conversation is still opening`;
      case "openingMic":
        return gt`Opening microphone`;
      case "sending":
        return gt`You can record once sending finishes`;
      case "thinking":
        return gt`You can record once the agent finishes`;
      case "needsYou":
        return gt`Respond to the request first`;
      case "offline":
        return gt`You can record when the connection returns`;
      case "unavailable":
        return gt`Voice dictation is not set up for this environment`;
      case "busy":
        return gt`Voice input is busy`;
      case null:
        return "";
    }
  })();

  const slotLabel = (slot: VoiceTransportSlot): string => {
    switch (slot.action) {
      case "previous":
        return gt`Previous segment`;
      case "next":
        return gt`Next segment`;
      case "pause":
        return slot.icon === "play" ? gt`Resume reading` : gt`Pause reading`;
      case "replay":
        return gt`Replay last reply`;
      case "stopPlayback":
        return gt`Stop reading`;
      case "record":
        return slot.icon === "send" ? gt`Send recording` : gt`Start recording`;
      case "cancelRecording":
        return gt`Cancel recording`;
      case "saveRecording":
        return gt`Stop and save`;
      case "deleteSaved":
        return gt`Delete recording`;
      case "playSaved":
        return savedPlaying ? gt`Pause recording` : gt`Play recording`;
      case "stopSavedPlayback":
        return gt`Stop playback`;
      case "liveStart":
        return gt`Start voice`;
      case "liveEnd":
        return gt`Stop voice`;
      case "mute":
        return slot.icon === "unmute" ? gt`Unmute microphone` : gt`Mute microphone`;
    }
  };

  const toOverlaySlot = (slot: VoiceTransportSlot): OverlaySlot => ({
    slot: slot.slot,
    action: slot.action,
    icon: slot.icon,
    label: slotLabel(slot),
    enabled: slot.enabled,
    ...(slot.solid ? { solid: true } : {}),
    ...(slot.halo ? { halo: true } : {}),
    ...(slot.callGo ? { callGo: true } : {}),
  });

  const speedFormat = new Intl.NumberFormat(formattingLocale);
  const speedLabel = `${speedFormat.format(readAloudVoice.settings.speed)}×`;
  const showSpeed =
    display.kind === "preparingSpeech" || display.kind === "reading" || display.kind === "paused";
  const clockStartedAtMs = (() => {
    switch (display.clock) {
      case "recording":
        return recordingStartedAtMs;
      case "thinking":
        return (
          workStartTime(options.activeWorkStartedAt ?? options.thread.runtime?.activityStartedAt) ??
          sentAtMs
        );
      case "live":
        return live.phase === "connected" ? liveStartedAtMs : undefined;
      case "none":
        return undefined;
    }
  })();
  const durationLabel =
    savedRecording &&
    (display.kind === "transcribing" || display.kind === "saved" || display.kind === "sendFailed")
      ? formatLiveDuration(0, savedRecording.durationMs)
      : undefined;

  const badgeLabel = display.savedBadge
    ? gt`Unsent recording`
    : display.pendingBadge
      ? gt`Waiting for you`
      : undefined;

  const trackActionConfig = (() => {
    switch (display.kind) {
      case "needsYou":
      case "agentFailed":
        return {
          trackAction: "open",
          trackActionLabel: gt`Open conversation`,
          trackActionIcon: "open",
        };
      case "saved":
        if (!canSendFollowUp) return {};
        return {
          trackAction: "sendSaved",
          trackActionLabel: gt({ context: "verb, send a voice recording" })`Send`,
          trackActionIcon: "send",
        };
      case "sendFailed":
        if (!canSendFollowUp) return {};
        return {
          trackAction: "sendSaved",
          trackActionLabel: gt`Retry sending`,
          trackActionIcon: "send",
        };
      case "readFailed":
        return {
          trackAction: "retryRead",
          trackActionLabel: gt`Retry`,
          trackActionIcon: "",
        };
      case "liveFailed":
        if (!canStartLiveNow) return {};
        return {
          trackAction: "liveStart",
          trackActionLabel: gt`Retry`,
          trackActionIcon: "",
        };
      default:
        return {};
    }
  })();

  const phoneControlAvailable = Boolean(
    options.phoneControl &&
    androidVoiceOverlay?.startPhoneShare &&
    options.canOperate &&
    options.connected,
  );
  const screenLabel = (() => {
    switch (phoneShare.phase) {
      case "reconnecting":
        return gt`Reconnecting device controls...`;
      case "active":
        return phoneShare.singleApp && phoneShare.appLabel
          ? gt`Access limited to ${{ app: phoneShare.appLabel }}`
          : gt`Agent has access to your apps`;
      case "pickingApp":
        return gt`Open an app and tap to share`;
      case "needsAccessibility":
        return gt`Enable accessibility service for app access`;
      case "off":
        return gt`Allow agent access to apps`;
    }
  })();
  const phoneShareLabel = !phoneShare.assistant
    ? screenLabel
    : phoneShare.screen
      ? `${screenLabel} · ${gt`Media and messages`}`
      : gt`Media and messages`;
  const phoneShareCompactLabel = phoneShare.assistant
    ? phoneShareLabel
    : phoneShare.singleApp && phoneShare.appLabel
      ? phoneShare.appLabel
      : gt`App access active`;
  const phoneShareStopLabel = gt({ context: "verb, stop sharing phone access" })`Stop`;
  const phoneSharePickLabel = gt`Share this app`;
  const phoneShareSettingsLabel = gt`Settings`;

  const effectiveOverlayInputMode: "write" | "voice" = mode === "live" ? "voice" : overlayInputMode;
  const overlayControls = (
    inputMode: "write" | "voice",
  ): Pick<OverlaySnapshot, "slots" | "inputMode" | "compactRed" | "callLayout"> => ({
    inputMode,
    slots:
      inputMode === "write"
        ? transport.slots.filter((slot) => slot.slot !== "red").map(toOverlaySlot)
        : transport.slots.map(toOverlaySlot),
    callLayout: inputMode !== "write" && transport.callLayout,
    compactRed:
      inputMode === "write"
        ? {
            slot: "red",
            action: "expandWrite",
            icon: "keyboard",
            label: gt`Write`,
            enabled: true,
          }
        : toOverlaySlot(transport.compactRed),
  });
  const snapshot: OverlaySnapshot = {
    title: displayTitle,
    ...(projectTitle ? { projectTitle } : {}),
    environmentId: threadRef.environmentId,
    threadId: threadRef.threadId,
    ...(presentation ? { serverTitle: presentation.entry.target.label } : {}),
    appearance: themeMode === "system" ? "system" : themeAppearance,
    direction,
    mode,
    ...overlayControls(effectiveOverlayInputMode),
    autoRead: mode === "read",
    canRead: options.canRead,
    canToggleAutoRead:
      mode === "read" ? canSelectMode(voiceState, "write") : canSelectMode(voiceState, "read"),
    autoReadLabel: mode === "read" ? gt`Turn off auto read aloud` : gt`Turn on auto read aloud`,
    canSendText: canSendFollowUp,
    writeModeLabel: gt`Write`,
    voiceModeLabel: gt`Speak`,
    writePlaceholder: gt`Write a message…`,
    writeSendLabel: gt({ context: "verb, send a text message" })`Send`,
    ...(replyPreviewText ? { replyPreview: replyPreviewText.slice(0, 2000) } : {}),
    phoneControlAvailable,
    phoneShareState: phoneShare.phase,
    phoneShareActive: phoneShare.active,
    phoneShareLabel,
    phoneShareCompactLabel,
    phoneShareStopLabel,
    phoneSharePickLabel,
    phoneShareSettingsLabel,
    ...(phoneShare.active ? { phoneShareNotice: phoneShareCompactLabel } : {}),
    kind: display.kind,
    tone: display.tone,
    icon:
      effectiveOverlayInputMode === "write" && display.kind === "ready" ? "keyboard" : display.icon,
    workingDots: display.workingDots,
    status: statusWord,
    ...(displayCaption ? { caption: displayCaption } : {}),
    ...(badgeLabel ? { badgeLabel } : {}),
    ...(clockStartedAtMs === undefined ? {} : { clockStartedAtMs }),
    ...(durationLabel ? { durationLabel } : {}),
    ...(showSpeed ? { speedLabel, speedAccessibilityLabel: gt`Reading speed` } : {}),
    ...(display.kind === "ready" && options.onStartNewThread
      ? { newThreadLabel: gt`New thread` }
      : {}),
    ...trackActionConfig,
    ...(playback?.index === undefined ? {} : { segmentIndex: playback.index }),
    ...(playback?.count === undefined ? {} : { segmentCount: playback.count }),
    savedPlaying,
    savedPlaybackProgress,
    deletePromptLabel: gt`Delete recording?`,
    deleteConfirmLabel: gt({ context: "verb, delete a voice recording" })`Delete`,
    deleteCancelLabel: gt`Back`,
    ...(disabledReasonLabel ? { disabledReasonLabel } : {}),
    ...(transport.compactSecondary
      ? { compactSecondary: toOverlaySlot(transport.compactSecondary) }
      : {}),
    panelTitle:
      mode === "live"
        ? isPcmLive
          ? gt`Live`
          : gt`Codex Live`
        : mode === "write"
          ? gt`T3 Code`
          : gt`Read aloud`,
    collapseLabel: gt`Collapse voice controls`,
    openLabel: gt`Open conversation`,
    endLabel: gt`End voice controls`,
  };

  return {
    display,
    transport,
    slotLabel,
    statusWord,
    displayCaption,
    badgeLabel,
    clockStartedAtMs,
    durationLabel,
    speedLabel: showSpeed ? speedLabel : undefined,
    disabledReasonLabel,
    failureText,
    snapshot,
    phoneShareLabel,
    phoneControlAvailable,
    canStartLiveNow,
    canRecordNow,
    overlayControls,
  };
}
