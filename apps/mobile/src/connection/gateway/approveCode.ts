import { msg } from "gt-react-native";

import * as Dialog from "../../components/ui/Dialog";
import { m } from "../../i18n/messages";
import type { GatewayAuth } from "./GatewayAuth";

export function approveGatewayCode(provider: GatewayAuth, code: string): Promise<boolean> {
  return new Promise((resolve) => {
    Dialog.alert(
      m(provider.messages.title),
      m(msg`Only approve the request if the browser shows this code: ${{ code }}`),
      [
        { text: m(msg("Cancel")), style: "cancel", onPress: () => resolve(false) },
        { text: m(msg("Continue")), onPress: () => resolve(true) },
      ],
      { cancelable: false },
    );
  });
}
