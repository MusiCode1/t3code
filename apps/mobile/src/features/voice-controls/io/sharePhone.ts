import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import type { PhoneExchange, ScopedThreadRef } from "@t3tools/contracts";

import { uuidv4 } from "../../../lib/uuid";
import { appAtomRegistry } from "../../../state/atom-registry";
import { serverEnvironment } from "../../../state/server";
import { androidVoiceOverlay } from "./androidVoiceOverlay";
import { readVoiceTargetAccess } from "./sendVoiceTranscript";

export async function sharePhone(ref: ScopedThreadRef, title: string) {
  const native = androidVoiceOverlay;
  if (!native?.sharePhone || !native.phoneShared || !native.phoneAction) return;
  const lease = uuidv4();
  const { environmentId, threadId } = ref;
  const initial = readVoiceTargetAccess(ref);
  if (!initial.connected || !initial.authorized || !initial.connection) return;
  const exchange = (kind: PhoneExchange["kind"], reply?: PhoneExchange["reply"]) =>
    runAtomCommand(
      appAtomRegistry,
      serverEnvironment.exchangePhone,
      {
        environmentId,
        input: { kind, threadId, lease, ...(reply ? { reply } : {}) },
      },
      { reportFailure: false },
    );
  if (!(await native.sharePhone(title, lease).catch(() => false))) return;
  try {
    let result = await exchange("start");
    while (
      result._tag === "Success" &&
      result.value.state !== "closed" &&
      (await native.phoneShared(lease))
    ) {
      const current = readVoiceTargetAccess(ref);
      if (!current.connected || !current.authorized || current.connection !== initial.connection)
        break;
      const request = result.value.request;
      if (request) {
        const message = await native.phoneAction(lease, request);
        result = await exchange("next", { id: request.id, message });
      } else {
        result = await exchange("next");
      }
    }
  } finally {
    await native.stopSharingPhone?.(lease);
    await exchange("stop");
  }
}
