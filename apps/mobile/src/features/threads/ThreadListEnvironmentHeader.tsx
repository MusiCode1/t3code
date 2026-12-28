import type { GroupedThreadListRowItem } from "@t3tools/client-runtime/state/thread-list";
import { useGT } from "gt-react-native";
import { Pressable } from "react-native";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { useUiLanguage } from "../../i18n";

export function ThreadListEnvironmentHeader(props: {
  readonly item: Extract<GroupedThreadListRowItem, { type: "list-environment-header" }>;
  readonly onToggle: () => void;
}) {
  const gt = useGT();
  const { direction } = useUiLanguage();
  const { label, count, connected, expanded } = props.item;
  const status = connected ? null : gt`Not connected`;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ expanded: expanded }}
      onPress={props.onToggle}
      className="min-h-12 flex-row items-center gap-2 border-b border-border-subtle px-5"
      style={({ pressed }) => ({ direction, opacity: pressed ? 0.6 : 1 })}
    >
      <Text
        className="min-w-0 flex-1 text-sm font-t3-medium text-foreground"
        style={{ textAlign: "start", writingDirection: direction }}
        numberOfLines={1}
      >
        {label}
      </Text>
      {status === null ? null : <Text className="text-xs text-foreground-muted">{status}</Text>}
      <Text className="text-xs tabular-nums text-foreground-muted">{count}</Text>
      <SymbolView
        name="chevron.down"
        size={12}
        tintColorClassName="accent-foreground-muted"
        style={{
          transform: [{ rotate: expanded ? "0deg" : direction === "rtl" ? "90deg" : "-90deg" }],
        }}
      />
    </Pressable>
  );
}
