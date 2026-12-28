import { useIsFocused, useNavigation } from "@react-navigation/native";
import IconAlertTriangleFilled from "@tabler/icons-react-native/IconAlertTriangleFilled";
import IconArrowUp from "@tabler/icons-react-native/IconArrowUp";
import IconBulbFilled from "@tabler/icons-react-native/IconBulbFilled";
import IconCircleCheckFilled from "@tabler/icons-react-native/IconCircleCheckFilled";
import IconFolder from "@tabler/icons-react-native/IconFolder";
import IconHandStop from "@tabler/icons-react-native/IconHandStop";
import IconMicrophoneFilled from "@tabler/icons-react-native/IconMicrophoneFilled";
import IconMicrophoneOff from "@tabler/icons-react-native/IconMicrophoneOff";
import IconPhoneFilled from "@tabler/icons-react-native/IconPhoneFilled";
import IconPictureInPictureOn from "@tabler/icons-react-native/IconPictureInPictureOn";
import IconPlayerPauseFilled from "@tabler/icons-react-native/IconPlayerPauseFilled";
import IconPlayerPlayFilled from "@tabler/icons-react-native/IconPlayerPlayFilled";
import IconPlayerRecordFilled from "@tabler/icons-react-native/IconPlayerRecordFilled";
import IconPlayerSkipBackFilled from "@tabler/icons-react-native/IconPlayerSkipBackFilled";
import IconPlayerSkipForwardFilled from "@tabler/icons-react-native/IconPlayerSkipForwardFilled";
import IconPlayerStopFilled from "@tabler/icons-react-native/IconPlayerStopFilled";
import IconSend from "@tabler/icons-react-native/IconSend";
import IconTextRecognition from "@tabler/icons-react-native/IconTextRecognition";
import IconTrashFilled from "@tabler/icons-react-native/IconTrashFilled";
import IconVolume from "@tabler/icons-react-native/IconVolume";
import IconWifiOff from "@tabler/icons-react-native/IconWifiOff";
import { useGT } from "gt-react-native";
import { useEffect, useRef, useState } from "react";
import {
  ActivityIndicator,
  Linking,
  Pressable,
  useWindowDimensions,
  View,
  type LayoutChangeEvent,
} from "react-native";
import Animated, {
  useAnimatedStyle,
  useReducedMotion,
  type SharedValue,
} from "react-native-reanimated";

import { AppText, ContentText } from "../../components/ui/AppText";
import { useAppearancePreferences } from "../settings/appearance/AppearancePreferencesProvider";
import { formatLiveDuration } from "@t3tools/client-runtime/voice-controls/voiceControls";
import type {
  VoiceDisplayIcon,
  VoiceTransportIcon,
  VoiceTransportSlot,
} from "@t3tools/client-runtime/voice-controls/voiceState";
import IconDeviceMobile from "@tabler/icons-react-native/IconDeviceMobile";
import { liveClockNow } from "./io/androidVoiceOverlay";
import { SavedRecordingCard } from "./SavedRecordingCard";
import type { ThreadVoiceControlsOptions } from "./threadVoiceControlsOptions";
import { useThreadVoiceControls } from "./useThreadVoiceControls";
import { voicePanelPalette, voicePanelSurface } from "./voicePanelTheme";

export type { VoiceMode } from "@t3tools/client-runtime/voice-controls/voiceControls";

const LIVE_WAVE_BARS = 36;
const LIVE_WAVE_IDS = Array.from({ length: LIVE_WAVE_BARS }, (_, i) => `lw-${i}`);
const SAVED_WAVE_BARS = 26;
const DOT_IDS = Array.from({ length: 36 }, (_, i) => `dt-${i}`);
const SEGMENT_IDS = Array.from({ length: 24 }, (_, i) => `sg-${i}`);
const STATIC_BARS = Array.from({ length: SAVED_WAVE_BARS }, (_, i) => ({
  id: `sw-${i}`,
  index: i,
  level: Math.max(
    0.14,
    Math.min(1, 0.16 + Math.abs(Math.sin(i * 0.55) * Math.cos(i * 0.21 + 1)) * 0.78),
  ),
}));

function StatusIcon({
  icon,
  color,
  size,
}: {
  readonly icon: VoiceDisplayIcon;
  readonly color: string;
  readonly size: number;
}) {
  switch (icon) {
    case "folder":
      return <IconFolder size={size} color={color} strokeWidth={2.1} />;
    case "mic":
      return <IconMicrophoneFilled size={size} color={color} />;
    case "record":
      return <IconPlayerRecordFilled size={size} color={color} />;
    case "saved":
      return <IconCircleCheckFilled size={size} color={color} />;
    case "transcribe":
      return <IconTextRecognition size={size} color={color} strokeWidth={2.1} />;
    case "send":
      return <IconSend size={size} color={color} strokeWidth={2.1} />;
    case "thinking":
      return <IconBulbFilled size={size} color={color} />;
    case "volume":
      return <IconVolume size={size} color={color} strokeWidth={2.1} />;
    case "pause":
      return <IconPlayerPauseFilled size={size} color={color} />;
    case "hand":
      return <IconHandStop size={size} color={color} strokeWidth={2.1} />;
    case "alert":
      return <IconAlertTriangleFilled size={size} color={color} />;
    case "offline":
      return <IconWifiOff size={size} color={color} strokeWidth={2.1} />;
    case "phone":
      return <IconPhoneFilled size={size} color={color} />;
    case "muted":
      return <IconMicrophoneOff size={size} color={color} strokeWidth={2.1} />;
  }
}

function TransportIcon({
  icon,
  color,
  size,
}: {
  readonly icon: VoiceTransportIcon;
  readonly color: string;
  readonly size: number;
}) {
  switch (icon) {
    case "previous":
      return <IconPlayerSkipBackFilled size={size} color={color} />;
    case "next":
      return <IconPlayerSkipForwardFilled size={size} color={color} />;
    case "play":
      return <IconPlayerPlayFilled size={size} color={color} />;
    case "pause":
      return <IconPlayerPauseFilled size={size} color={color} />;
    case "stop":
      return <IconPlayerStopFilled size={size} color={color} />;
    case "trash":
      return <IconTrashFilled size={size} color={color} />;
    case "mic":
    case "unmute":
      return <IconMicrophoneFilled size={size} color={color} />;
    case "send":
      return <IconArrowUp size={size} color={color} strokeWidth={2.4} />;
    case "phone":
      return <IconPhoneFilled size={size} color={color} />;
    case "hangup":
      return (
        <View style={{ transform: [{ rotate: "135deg" }] }}>
          <IconPhoneFilled size={size} color={color} />
        </View>
      );
    case "mute":
      return <IconMicrophoneOff size={size} color={color} strokeWidth={2.1} />;
  }
}

function PanelClock({
  startedAtMs,
  color,
}: {
  readonly startedAtMs: number;
  readonly color: string;
}) {
  const [nowMs, setNowMs] = useState(liveClockNow);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- refresh elapsed timer once per second while active
  useEffect(() => {
    const timer = setInterval(() => setNowMs(liveClockNow()), 1000);
    return () => clearInterval(timer);
  }, []);
  return (
    <AppText
      importantForAccessibility="no"
      style={{
        color,
        fontSize: 22,
        fontWeight: "500",
        fontVariant: ["tabular-nums"],
        writingDirection: "ltr",
      }}
    >
      {formatLiveDuration(startedAtMs, nowMs)}
    </AppText>
  );
}

function WorkingDots({ color }: { readonly color: string }) {
  const reducedMotion = useReducedMotion();
  const [step, setStep] = useState(0);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- step 3 dots twice per second while waiting
  useEffect(() => {
    if (reducedMotion) return;
    const timer = setInterval(() => setStep((s) => (s + 1) % 3), 500);
    return () => clearInterval(timer);
  }, [reducedMotion]);
  return (
    <View
      importantForAccessibility="no-hide-descendants"
      className="flex-row items-center gap-1 ms-1"
    >
      {[0, 1, 2].map((i) => (
        <View
          key={i}
          style={{
            width: 5,
            height: 5,
            borderRadius: 2.5,
            backgroundColor: color,
            opacity: reducedMotion || i === step ? 1 : 0.25,
          }}
        />
      ))}
    </View>
  );
}

function LiveWaveBar({
  index,
  levels,
  color,
}: {
  readonly index: number;
  readonly levels: SharedValue<ReadonlyArray<number>>;
  readonly color: string;
}) {
  const style = useAnimatedStyle(() => {
    const arr = levels.value;
    const sampleIdx = arr.length - LIVE_WAVE_BARS + index;
    const level = sampleIdx >= 0 && sampleIdx < arr.length ? (arr[sampleIdx] ?? 0) : 0;
    return { height: Math.max(3, Math.round(3 + level * 29)) };
  });
  return <Animated.View style={[{ width: 3, borderRadius: 1.5, backgroundColor: color }, style]} />;
}

function LiveWaveform({
  levels,
  color,
}: {
  readonly levels: SharedValue<ReadonlyArray<number>>;
  readonly color: string;
}) {
  return (
    <View
      importantForAccessibility="no-hide-descendants"
      className="h-9 flex-1 flex-row items-center justify-between"
      style={{ direction: "ltr" }}
    >
      {LIVE_WAVE_IDS.map((id, index) => (
        <LiveWaveBar key={id} index={index} levels={levels} color={color} />
      ))}
    </View>
  );
}

function StaticWaveform({
  activeColor,
  trackColor,
  progress,
}: {
  readonly activeColor: string;
  readonly trackColor: string;
  readonly progress: number;
}) {
  return (
    <View
      importantForAccessibility="no-hide-descendants"
      className="h-9 flex-1 flex-row items-center justify-between"
      style={{ direction: "ltr" }}
    >
      {STATIC_BARS.map((bar) => {
        const filled = progress >= 1 || bar.index / STATIC_BARS.length <= progress;
        return (
          <View
            key={bar.id}
            style={{
              width: 3,
              height: Math.max(3, Math.round(3 + bar.level * 28)),
              borderRadius: 1.5,
              backgroundColor: filled ? activeColor : trackColor,
            }}
          />
        );
      })}
    </View>
  );
}

function DotBaseline({ color }: { readonly color: string }) {
  return (
    <View
      importantForAccessibility="no-hide-descendants"
      className="h-9 flex-1 flex-row items-center justify-between"
      style={{ direction: "ltr" }}
    >
      {DOT_IDS.map((id) => (
        <View key={id} style={{ width: 3, height: 3, borderRadius: 1.5, backgroundColor: color }} />
      ))}
    </View>
  );
}

function SegmentProgress({
  index,
  count,
  filled,
  activeColor,
  trackColor,
}: {
  readonly index: number;
  readonly count: number;
  readonly filled: boolean;
  readonly activeColor: string;
  readonly trackColor: string;
}) {
  const total = Math.max(1, Math.min(24, count || 1));
  return (
    <View
      accessibilityRole="progressbar"
      accessibilityValue={{ min: 0, max: total, now: filled ? index + 1 : 0 }}
      className="h-9 flex-1 flex-row items-center gap-1"
      style={{ direction: "ltr" }}
    >
      {SEGMENT_IDS.slice(0, total).map((id, i) => (
        <View
          key={id}
          className="flex-1"
          style={{
            height: 6,
            borderRadius: 3,
            backgroundColor: filled && i <= index ? activeColor : trackColor,
          }}
        />
      ))}
    </View>
  );
}

export function AndroidThreadVoiceControls(
  props: ThreadVoiceControlsOptions & {
    readonly phoneControl?: boolean;
    readonly onLayout: (event: LayoutChangeEvent) => void;
    readonly bottomInset: number;
  },
) {
  const gt = useGT();
  const { width, fontScale } = useWindowDimensions();
  const { themeAppearance } = useAppearancePreferences();
  const focused = useIsFocused();
  const navigation = useNavigation();
  const voice = useThreadVoiceControls(props, focused, navigation);
  const [confirmingDeleteKind, setConfirmingDeleteKind] = useState<string | null>(null);
  const [whyState, setWhyState] = useState<{ readonly kind: string; readonly text: string } | null>(
    null,
  );
  const whyTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const kind = voice.display.kind;
  const confirmingDelete = confirmingDeleteKind === kind;
  const whyText = whyState?.kind === kind ? whyState.text : "";

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- clear why-message timer on unmount
  useEffect(
    () => () => {
      if (whyTimer.current) clearTimeout(whyTimer.current);
    },
    [],
  );

  const modes = [
    { mode: "write" as const, label: gt`Write` },
    ...(props.canRead || voice.mode === "read"
      ? [{ mode: "read" as const, label: gt`Read aloud` }]
      : []),
    ...(props.liveTransport !== undefined || voice.mode === "live"
      ? [{ mode: "live" as const, label: gt`Live` }]
      : []),
  ];
  if (modes.length === 1 && !voice.overlayAvailable) return null;
  const compactModeRow = width < (voice.phoneShare.available ? 420 : 360) * fontScale;
  const modePadding = compactModeRow ? "px-2" : "px-4";
  const floatingLabel = voice.floating ? gt`End floating` : gt`Floating`;

  const palette = voicePanelPalette(themeAppearance === "dark");
  const surface = voicePanelSurface(palette, voice.display.tone, voice.display.tinted);
  const toneColors = palette.tones[voice.display.tone];

  const floatingButton = voice.overlayAvailable ? (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={floatingLabel}
      disabled={
        voice.overlayPending || (!voice.floating && (!props.canOperate || !props.connected))
      }
      onPress={voice.floating ? voice.end : () => void voice.beginOverlay()}
      className={`h-10 min-w-0 flex-row items-center rounded-full active:opacity-70 disabled:opacity-40 ${compactModeRow ? "w-11 shrink-0 justify-center" : "shrink gap-1.5 px-2"}`}
    >
      <View className="shrink-0">
        <IconPictureInPictureOn size={20} color={palette.muted} strokeWidth={2} />
      </View>
      {compactModeRow ? null : (
        <AppText
          className="min-w-0 shrink text-[14.5px] font-semibold"
          numberOfLines={1}
          style={{ color: palette.muted }}
        >
          {floatingLabel}
        </AppText>
      )}
    </Pressable>
  ) : null;

  const phoneButton = voice.phoneShare.available ? (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{
        selected: voice.phoneShare.active,
        busy: voice.phoneShare.reconnecting,
      }}
      accessibilityLabel={
        voice.phoneShare.active || voice.phoneShare.reconnecting
          ? `${voice.phoneShare.label}. ${gt`Stop sharing`}`
          : voice.phoneShare.label
      }
      onPress={voice.phoneShare.toggle}
      onLongPress={voice.phoneShare.active ? voice.phoneShare.stop : undefined}
      className="h-10 w-11 shrink-0 items-center justify-center rounded-full active:opacity-70"
      style={voice.phoneShare.active ? { backgroundColor: palette.tones.listen.solid } : undefined}
    >
      {voice.phoneShare.reconnecting ? (
        <ActivityIndicator size="small" color={palette.muted} />
      ) : (
        <IconDeviceMobile
          size={20}
          color={voice.phoneShare.active ? palette.onSolid : palette.muted}
          strokeWidth={2}
        />
      )}
    </Pressable>
  ) : null;

  const phoneAccess =
    voice.phoneShare.active || voice.phoneShare.reconnecting ? (
      <View className="mt-1 flex-row items-center gap-2">
        <AppText className="flex-1 text-sm" style={{ color: palette.text }}>
          {voice.phoneShare.label}
        </AppText>
        <Pressable
          accessibilityRole="button"
          className="min-h-11 justify-center px-2"
          onPress={voice.phoneShare.stop}
        >
          <AppText className="text-sm font-semibold" style={{ color: palette.text }}>
            {gt`Stop sharing`}
          </AppText>
        </Pressable>
      </View>
    ) : null;

  const overlayErrorNotice = voice.overlayError ? (
    <View className="mt-2 gap-1">
      <AppText
        accessibilityLiveRegion="polite"
        className="text-center text-sm"
        style={{ color: palette.muted }}
      >
        {
          {
            "overlay-permission": gt`Allow display over other apps to use floating controls.`,
            "microphone-permission": gt`Allow microphone access for floating voice calls or recording.`,
            "notifications-permission": gt`Allow notifications in Android settings to use floating controls.`,
            unavailable: gt`Could not open floating controls.`,
          }[voice.overlayError]
        }{" "}
        {gt`You can continue in this conversation.`}
      </AppText>
      {voice.overlayError === "notifications-permission" ||
      voice.overlayError === "microphone-permission" ? (
        <Pressable
          accessibilityRole="button"
          className="min-h-11 items-center justify-center"
          onPress={() => void Linking.openSettings().catch(() => undefined)}
        >
          <AppText className="text-sm font-semibold" style={{ color: palette.text }}>
            {gt`Open settings`}
          </AppText>
        </Pressable>
      ) : null}
    </View>
  ) : null;

  const showDisabledReason = () => {
    if (!voice.disabledReasonLabel) return;
    setWhyState({ kind, text: voice.disabledReasonLabel });
    if (whyTimer.current) clearTimeout(whyTimer.current);
    whyTimer.current = setTimeout(() => {
      setWhyState(null);
      whyTimer.current = null;
    }, 3500);
  };

  if (voice.mode === "write") {
    return (
      <View onLayout={props.onLayout} className="shrink-0 gap-2 bg-screen px-4 pt-1">
        <View className="flex-row items-center justify-between gap-1">
          <View
            className="h-10 min-w-0 shrink flex-row rounded-full p-[3px]"
            style={{ backgroundColor: palette.soft }}
          >
            {modes.map(({ mode, label }) => {
              const selected = voice.mode === mode;
              return (
                <Pressable
                  key={mode}
                  accessibilityRole="tab"
                  accessibilityState={{ selected, disabled: !voice.canSelect(mode) }}
                  disabled={!voice.canSelect(mode)}
                  onPress={() => voice.select(mode)}
                  className={`min-w-0 shrink justify-center rounded-full disabled:opacity-40 ${modePadding}`}
                  style={selected ? { backgroundColor: palette.surface } : undefined}
                >
                  <AppText
                    className="text-[15px] font-semibold"
                    numberOfLines={1}
                    style={{ color: selected ? palette.text : palette.muted }}
                  >
                    {label}
                  </AppText>
                </Pressable>
              );
            })}
          </View>
          {phoneButton}
          {floatingButton}
        </View>
        {voice.saved ? (
          <SavedRecordingCard key={voice.saved.recording.id} {...voice.saved} />
        ) : null}
        {phoneAccess}
        {overlayErrorNotice}
      </View>
    );
  }

  const isApprovalReplace = voice.display.kind === "needsYou" && props.pendingRequest;
  const showingWhy = whyText.length > 0;
  const captionText = showingWhy ? whyText : voice.caption;

  const renderSlotButton = (slot: VoiceTransportSlot) => {
    const isRed = slot.slot === "red";
    const size = isRed ? 76 : 58;
    const iconSize = isRed ? 34 : 26;
    const active = slot.enabled || (isRed && slot.solid === true);
    const bgColor = isRed
      ? slot.callGo && active
        ? palette.callGo
        : active
          ? palette.stop
          : palette.pale
      : active
        ? surface.soft
        : "transparent";
    const fgColor = isRed
      ? active
        ? "#ffffff"
        : palette.onPale
      : active
        ? palette.text
        : palette.disabledIcon;

    const handlePress = () => {
      if (slot.action === "deleteSaved" && slot.enabled) {
        setConfirmingDeleteKind(kind);
        return;
      }
      if (slot.enabled) {
        voice.runTransport(slot.action);
        return;
      }
      if (isRed) showDisabledReason();
    };

    return (
      <View
        key={slot.slot}
        style={
          isRed && slot.halo
            ? {
                width: size + 10,
                height: size + 10,
                borderRadius: (size + 10) / 2,
                backgroundColor: palette.halo,
                alignItems: "center",
                justifyContent: "center",
                margin: -5,
              }
            : undefined
        }
      >
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={voice.slotLabel(slot)}
          accessibilityState={{ disabled: !slot.enabled }}
          disabled={!slot.enabled && !isRed}
          onPress={handlePress}
          style={({ pressed }) => ({
            width: size,
            height: size,
            borderRadius: size / 2,
            backgroundColor: bgColor,
            alignItems: "center",
            justifyContent: "center",
            transform: pressed && active ? [{ scale: 0.95 }] : undefined,
            opacity: pressed && active ? 0.88 : 1,
          })}
        >
          <TransportIcon icon={slot.icon} color={fgColor} size={iconSize} />
        </Pressable>
      </View>
    );
  };

  const renderTrack = () => {
    if (confirmingDelete && (kind === "saved" || kind === "sendFailed")) {
      return (
        <View className="h-10 flex-row items-center gap-2">
          <AppText
            className="flex-1 text-[14.5px] font-semibold"
            numberOfLines={1}
            style={{ color: palette.text }}
          >
            {gt`Delete recording?`}
          </AppText>
          <Pressable
            accessibilityRole="button"
            onPress={() => {
              setConfirmingDeleteKind(null);
              voice.removeSavedRecording();
            }}
            className="h-10 items-center justify-center rounded-full px-4 active:opacity-80"
            style={{ backgroundColor: palette.stop }}
          >
            <AppText className="text-[14.5px] font-semibold" style={{ color: "#ffffff" }}>
              {gt({ context: "verb, delete a voice recording" })`Delete`}
            </AppText>
          </Pressable>
          <Pressable
            accessibilityRole="button"
            onPress={() => setConfirmingDeleteKind(null)}
            className="h-10 items-center justify-center rounded-full px-4 active:opacity-80"
            style={{ backgroundColor: surface.soft }}
          >
            <AppText className="text-[14.5px] font-semibold" style={{ color: palette.text }}>
              {gt`Back`}
            </AppText>
          </Pressable>
        </View>
      );
    }

    if (kind === "recording") {
      return (
        <View className="h-10 flex-row items-center">
          <LiveWaveform levels={voice.audioLevels} color={toneColors.solid} />
        </View>
      );
    }

    if (kind === "transcribing") {
      return (
        <View className="h-10 flex-row items-center">
          <StaticWaveform activeColor={toneColors.solid} trackColor={surface.track} progress={1} />
        </View>
      );
    }

    if (kind === "saved" || kind === "sendFailed") {
      const btnBg = kind === "saved" ? palette.ink : toneColors.solid;
      const btnFg = kind === "saved" ? palette.onInk : palette.onSolid;
      return (
        <View className="h-10 flex-row items-center gap-2.5">
          <StaticWaveform
            activeColor={toneColors.solid}
            trackColor={surface.track}
            progress={voice.savedPlaying ? voice.savedPlaybackProgress : 1}
          />
          <Pressable
            accessibilityRole="button"
            disabled={!voice.saved?.canSend}
            onPress={voice.sendSavedRecording}
            className="h-10 flex-row items-center justify-center gap-1.5 rounded-full px-4 active:opacity-80 disabled:opacity-40"
            style={{ backgroundColor: btnBg }}
          >
            <IconArrowUp size={18} color={btnFg} strokeWidth={2.4} />
            <AppText className="text-[15px] font-semibold" style={{ color: btnFg }}>
              {kind === "sendFailed"
                ? gt`Retry sending`
                : gt({ context: "verb, send a voice recording" })`Send`}
            </AppText>
          </Pressable>
        </View>
      );
    }

    if (kind === "preparingSpeech" || kind === "reading" || kind === "paused") {
      return (
        <View className="h-10 flex-row items-center">
          <SegmentProgress
            index={voice.segmentIndex}
            count={voice.segmentCount}
            filled={kind !== "preparingSpeech"}
            activeColor={toneColors.solid}
            trackColor={surface.track}
          />
        </View>
      );
    }

    if (kind === "readFailed" || kind === "liveFailed") {
      return (
        <View className="h-10 flex-row items-center">
          <Pressable
            accessibilityRole="button"
            disabled={kind === "liveFailed" && !voice.transport.compactRed.enabled}
            onPress={
              kind === "readFailed" ? voice.retryRead : () => voice.runTransport("liveStart")
            }
            className="h-10 flex-1 items-center justify-center rounded-full px-4 active:opacity-80"
            style={{ backgroundColor: toneColors.solid }}
          >
            <AppText className="text-[15px] font-semibold" style={{ color: palette.onSolid }}>
              {gt`Retry`}
            </AppText>
          </Pressable>
        </View>
      );
    }

    if (voice.display.live || isApprovalReplace) {
      return <View className={isApprovalReplace ? "h-1" : "h-10"} />;
    }

    return (
      <View className="h-10 flex-row items-center">
        <DotBaseline color={surface.track} />
      </View>
    );
  };

  return (
    <View
      onLayout={props.onLayout}
      className="shrink-0 px-4 pt-3"
      style={{
        backgroundColor: surface.background,
        borderTopLeftRadius: 28,
        borderTopRightRadius: 28,
        paddingBottom: isApprovalReplace ? 8 : props.bottomInset + 16,
      }}
    >
      {/* Top row: compact mode switcher + floating window button */}
      <View className="mb-3 h-10 flex-row items-center justify-between gap-1">
        <View
          className="h-10 min-w-0 shrink flex-row rounded-full p-[3px]"
          style={{ backgroundColor: surface.soft }}
        >
          {modes.map(({ mode, label }) => {
            const selected = voice.mode === mode;
            return (
              <Pressable
                key={mode}
                accessibilityRole="tab"
                accessibilityState={{ selected, disabled: !voice.canSelect(mode) }}
                disabled={!voice.canSelect(mode)}
                onPress={() => voice.select(mode)}
                className={`min-w-0 shrink justify-center rounded-full disabled:opacity-40 ${modePadding}`}
                style={selected ? { backgroundColor: palette.surface } : undefined}
              >
                <AppText
                  className="text-[15px] font-semibold"
                  numberOfLines={1}
                  style={{ color: selected ? palette.text : palette.muted }}
                >
                  {label}
                </AppText>
              </Pressable>
            );
          })}
        </View>
        {phoneButton}
        {floatingButton}
      </View>

      {/* Display Row 1: status icon + word + dots + end slot */}
      <View className="h-9 flex-row items-center gap-2">
        <StatusIcon icon={voice.display.icon} color={toneColors.solid} size={25} />
        <AppText
          accessibilityLiveRegion="polite"
          numberOfLines={1}
          style={{ color: palette.text, fontSize: 23, fontWeight: "700", lineHeight: 28 }}
        >
          {voice.statusWord}
        </AppText>
        {voice.display.workingDots ? <WorkingDots color={toneColors.solid} /> : null}
        <View className="flex-1" />
        {voice.clockStartedAtMs !== undefined ? (
          <PanelClock startedAtMs={voice.clockStartedAtMs} color={palette.text} />
        ) : voice.durationLabel ? (
          <AppText
            style={{
              color: palette.muted,
              fontSize: 19,
              fontWeight: "500",
              fontVariant: ["tabular-nums"],
              writingDirection: "ltr",
            }}
          >
            {voice.durationLabel}
          </AppText>
        ) : voice.speedLabel ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={gt`Reading speed`}
            onPress={voice.cycleSpeed}
            className="h-8 items-center justify-center rounded-full px-3 active:opacity-75"
            style={{ backgroundColor: surface.soft }}
          >
            <AppText
              className="text-[14.5px] font-semibold"
              style={{
                color: palette.text,
                fontVariant: ["tabular-nums"],
                writingDirection: "ltr",
              }}
            >
              {voice.speedLabel}
            </AppText>
          </Pressable>
        ) : null}
      </View>

      {/* Display Row 2: caption + optional badge */}
      <View className="mt-1 h-6 flex-row items-center gap-2">
        <ContentText
          numberOfLines={1}
          className="flex-1 text-[15px]"
          style={{
            color: showingWhy ? palette.text : palette.muted,
            fontWeight: showingWhy ? "600" : "400",
          }}
        >
          {captionText}
        </ContentText>
        {voice.badgeLabel ? (
          <View
            className="rounded-full px-2.5 py-0.5"
            style={{ backgroundColor: palette.tones.need.bg }}
          >
            <AppText className="text-[12px] font-semibold" style={{ color: palette.text }}>
              {voice.badgeLabel}
            </AppText>
          </View>
        ) : null}
      </View>

      {/* Display Row 3: waveform / progress / action / delete confirmation */}
      <View className="mt-1">{renderTrack()}</View>

      {/* Bottom Row: fixed LTR transport keys (omitted in chat when pending request card replaces them) */}
      {!isApprovalReplace ? (
        <View
          className="mt-3.5 h-[76px] flex-row items-center"
          style={{
            direction: "ltr",
            justifyContent: voice.transport.callLayout ? "center" : "space-between",
            gap: voice.transport.callLayout ? 26 : 0,
          }}
        >
          {voice.transport.slots.map(renderSlotButton)}
        </View>
      ) : null}

      {phoneAccess}
      {overlayErrorNotice}
    </View>
  );
}
