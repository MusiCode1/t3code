import { useAtomValue } from "@effect/atom-react";
import { useGT } from "gt-react-native";
import { useState } from "react";

import { ListActionRow } from "../../../components/ui/ListActionRow";
import { makePermissionStatusAtom } from "../../../lib/permissionStatusAtom";
import { androidVoiceOverlay } from "../io/androidVoiceOverlay";

const roleAtom = makePermissionStatusAtom<"active" | "inactive" | "unavailable">({
  label: "mobile:android-assistant-role",
  initial: "unavailable",
  read: () =>
    androidVoiceOverlay?.assistantRole?.().catch(() => "unavailable") ??
    Promise.resolve("unavailable"),
});

export function AndroidAssistantSettings() {
  const gt = useGT();
  const role = useAtomValue(roleAtom);
  const [failed, setFailed] = useState(false);
  if (!androidVoiceOverlay?.chooseAssistant) return null;
  return (
    <ListActionRow
      label={gt`Default assistant`}
      description={
        failed || role === "unavailable"
          ? gt`Not available on this device`
          : role === "active"
            ? gt`T3 Code`
            : gt`Choose in Android settings`
      }
      disabled={role === "unavailable"}
      onPress={() => {
        void androidVoiceOverlay
          ?.chooseAssistant?.()
          .then((opened) => setFailed(!opened))
          .catch(() => setFailed(true));
      }}
    />
  );
}
