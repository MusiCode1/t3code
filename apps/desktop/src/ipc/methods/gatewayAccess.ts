import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
// fork(gateway-auth): Bind Access operations to the trusted desktop renderer.
import { desktopAccess } from "@t3tools/gateway-auth-electron/access";
import * as ElectronWindow from "../../electron/ElectronWindow.ts";
import * as DesktopIpc from "../DesktopIpc.ts";
import { GATEWAY_ACCESS_CHANNEL } from "../channels.ts";

class DesktopGatewayAccessError extends Schema.TaggedError<DesktopGatewayAccessError>()(
  "DesktopGatewayAccessError",
  {},
) {
  override get message() {
    return "Cloudflare Access operation failed";
  }
}

const Url = Schema.String.check(Schema.isMaxLength(4096));
const Id = Schema.String.check(Schema.isMaxLength(36));

export const gatewayAccess = DesktopIpc.makeIpcMethod({
  channel: GATEWAY_ACCESS_CHANNEL,
  payload: Schema.Union([
    Schema.TaggedStruct("status", { url: Url }),
    Schema.TaggedStruct("forget", { url: Url }),
    Schema.TaggedStruct("begin", { url: Url }),
    Schema.TaggedStruct("open", { id: Id }),
    Schema.TaggedStruct("finish", { id: Id, paired: Schema.Boolean }),
  ]),
  result: Schema.Union([
    Schema.Null,
    Schema.Boolean,
    Schema.Literals(["missing", "active", "expired", "unavailable"]),
    Schema.Struct({ id: Id, code: Schema.String }),
    Schema.Struct({ origin: Url, pairingCredential: Schema.String }),
  ]),
  handler: Effect.fn("desktop.ipc.gatewayAccess")(function* (input, event) {
    const window = yield* (yield* ElectronWindow.ElectronWindow).main;
    if (Option.isNone(window) || window.value.webContents.id !== event?.sender.id) return null;
    const parent = window.value;
    return yield* Effect.tryPromise({
      try: async () => {
        switch (input._tag) {
          case "status":
            return desktopAccess.status(input.url);
          case "forget":
            await desktopAccess.forget(input.url);
            return true;
          case "begin":
            return desktopAccess.beginSignIn(input.url, parent);
          case "open":
            return desktopAccess.openSignIn(input.id, parent);
          case "finish":
            return desktopAccess.finishSignIn(input.id, parent, input.paired);
        }
      },
      catch: () => new DesktopGatewayAccessError(),
    });
  }),
});
