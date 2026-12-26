import { requireOptionalNativeModule } from "expo";
import { Platform } from "react-native";

const native =
  Platform.OS === "android"
    ? requireOptionalNativeModule<{
        waitForCompletionGrace?(delayMs: number): Promise<void>;
      }>("T3AgentNotifications")
    : null;

export function scheduleAndroidBackgroundDelay(
  callback: () => void,
  delayMs: number,
  onFailure: (error: unknown) => void,
): (() => void) | undefined {
  // React Native's frame timers stop when the Android Activity pauses.
  const wait = native?.waitForCompletionGrace?.(delayMs);
  if (!wait) return undefined;

  let cancelled = false;
  void wait
    .then(() => {
      if (!cancelled) callback();
    })
    .catch((error: unknown) => {
      if (!cancelled) onFailure(error);
    });
  return () => {
    cancelled = true;
  };
}
