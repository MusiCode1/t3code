import type { ReactNode } from "react";
import { View } from "react-native";

import { SymbolView } from "../../components/ui/AppSymbol";
import { selectedThreadRowColors } from "./thread-list-row-appearance";

export function renderSavedRecordingStatus(status: ReactNode, selected: boolean, iconSize: number) {
  return (
    <View className="flex-row items-center gap-1">
      <SymbolView
        name="mic"
        size={iconSize}
        tintColorClassName={
          selected ? selectedThreadRowColors.iconTintClassName : "accent-adaptive-sky-600-400"
        }
        type="monochrome"
        weight="semibold"
      />
      {status}
    </View>
  );
}
