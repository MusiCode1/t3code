// fork(gateway-auth): Read the confirmation message from the gateway catalog.
import { confirmGatewayCode } from "@t3tools/gateway-auth-react-native/messages";
import { getMessages, msg } from "gt-react-native";

import * as Dialog from "../../components/ui/Dialog";
import type { GatewayAuth } from "./GatewayAuth";

export async function approveGatewayCode(provider: GatewayAuth, code: string): Promise<boolean> {
  const m = await getMessages();
  return new Promise((resolve) => {
    Dialog.alert(
      m(provider.messages.title),
      m(confirmGatewayCode(code)),
      [
        { text: m(msg("Cancel")), style: "cancel", onPress: () => resolve(false) },
        { text: m(msg("Continue")), onPress: () => resolve(true) },
      ],
      { cancelable: false },
    );
  });
}
