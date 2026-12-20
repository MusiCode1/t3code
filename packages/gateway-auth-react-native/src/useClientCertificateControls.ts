import { useGT } from "gt-react-native";
import { useState } from "react";

import {
  chooseClientCertificate,
  forgetClientCertificate,
  hasClientCertificateBinding,
  supportsClientCertificateEnrollment,
} from "./clientCertificate.ts";

export function useClientCertificateControls(origin: string, onChange?: () => void) {
  const gt = useGT();
  const [supported] = useState(supportsClientCertificateEnrollment);
  const [enrolled, setEnrolled] = useState(() => supported && hasClientCertificateBinding(origin));
  const [busy, setBusy] = useState(false);
  const [outcome, setOutcome] = useState<"cancelled" | "failed" | null>(null);
  if (!supported) return null;

  async function change(remove: boolean) {
    setBusy(true);
    setOutcome(null);
    const changed = await (
      remove
        ? forgetClientCertificate(origin).then(() => true)
        : chooseClientCertificate(origin, true)
    ).catch(() => null);
    setBusy(false);
    if (changed !== true) {
      setOutcome(changed === false ? "cancelled" : "failed");
      return;
    }
    setEnrolled(!remove);
    onChange?.();
  }

  return {
    busy,
    chooseLabel: enrolled ? gt`Change client certificate` : gt`Choose client certificate`,
    removeLabel: enrolled ? gt`Remove client certificate` : null,
    status:
      outcome === "failed"
        ? gt`Could not update the client certificate.`
        : outcome === "cancelled"
          ? gt`No client certificate was selected.`
          : enrolled
            ? gt`Client certificate selected for ${{ origin }}.`
            : null,
    choose: () => void change(false),
    remove: () => void change(true),
  };
}
