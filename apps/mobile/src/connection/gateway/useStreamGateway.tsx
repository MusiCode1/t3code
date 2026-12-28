import { useGT } from "gt-react-native";

import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import { Button } from "../../components/ui/Button";
import { useAccessWebViewCookie } from "../useAccessWebViewCookie";

export function useStreamGateway(httpBase: string, attempt: number, retry: () => void) {
  const gt = useGT();
  const cookie = useAccessWebViewCookie(httpBase, attempt);
  return {
    baseUrl: cookie === "access" ? `${new URL(httpBase).origin}/` : null,
    fallback:
      cookie === "pending" ? (
        <AppActivityIndicator colorClassName="accent-icon" />
      ) : cookie === "failed" ? (
        <Button label={gt`Reconnect`} tone="secondary" onPress={retry} />
      ) : null,
  };
}
