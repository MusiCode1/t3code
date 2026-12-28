import { useGT } from "gt-react-native";
import { useNavigation } from "@react-navigation/native";
import { useSyncExternalStore, type ReactNode } from "react";
import { Platform, View } from "react-native";
import { ScreenScrollView as ScrollView } from "../../components/ui/ScreenScrollView";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useAndroidControlSizing } from "../../components/ui/useAndroidControlSizing";
import { activeGlobalReadAloud } from "../read-aloud/globalReadAloud";
import { useAndroidFloatingTabs } from "./appearance/AppearancePreferencesProvider";
// fork(android-assistant) Android default assistant role
import { AndroidAssistantSettings } from "../voice-controls/assistant/AndroidAssistantSettings";
import { PrimaryButtonSettings } from "../voice-controls/primary-button/PrimaryButtonSettings";
import { SegmentedControl } from "../../components/ui/SegmentedControl";
// fork(voice-controls) import-android-read-aloud-section
import { AndroidReadAloudSection } from "./AndroidReadAloudSection";

export type VoiceSection = "reading" | "dictation" | "assistant";

export function AndroidVoiceSettingsLayout({
  requested,
  children,
}: {
  requested: VoiceSection | undefined;
  children: ReactNode;
}) {
  const gt = useGT();
  const navigation = useNavigation();
  const section =
    Platform.OS !== "android"
      ? "dictation"
      : requested === "assistant" || requested === "dictation"
        ? requested
        : "reading";
  const insets = useSafeAreaInsets();
  const player = useSyncExternalStore(
    activeGlobalReadAloud.subscribe,
    activeGlobalReadAloud.getBackground,
  );
  const { fabClearance } = useAndroidControlSizing();
  const floatingTabs = useAndroidFloatingTabs();
  return (
    <>
      {Platform.OS === "android" && (
        <View className="px-5 py-3">
          <SegmentedControl<VoiceSection>
            role="tab"
            fitLabels
            options={[
              {
                value: "reading",
                label: gt({ context: "short voice settings tab" })`Read aloud`,
                accessibilityLabel: gt`Read aloud`,
              },
              { value: "dictation", label: gt`Dictation` },
              { value: "assistant", label: gt`Assistant` },
            ]}
            selected={section}
            onSelect={(next) => navigation.setParams({ section: next })}
          />
        </View>
      )}
      <ScrollView
        key={section}
        keyboardShouldPersistTaps={Platform.OS === "android" ? "handled" : undefined}
        contentInsetAdjustmentBehavior="automatic"
        showsVerticalScrollIndicator={false}
        className="flex-1"
        contentContainerClassName={
          Platform.OS === "android" ? "gap-3 px-5 pt-3" : "gap-3 px-5 pt-4"
        }
        contentContainerStyle={{
          paddingBottom: Math.max(
            Math.max(insets.bottom, 18) + 18,
            Platform.OS === "android" && player
              ? fabClearance + 16 + (floatingTabs ? insets.bottom : 0)
              : 0,
          ),
        }}
      >
        {section === "reading" ? (
          <AndroidReadAloudSection />
        ) : section === "assistant" ? (
          <>
            <AndroidAssistantSettings />
            <PrimaryButtonSettings />
          </>
        ) : (
          children
        )}
      </ScrollView>
    </>
  );
}
