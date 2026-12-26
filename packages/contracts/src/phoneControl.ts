import * as Schema from "effect/Schema";
import { ThreadId, TrimmedNonEmptyString } from "./baseSchemas.ts";

const Key = TrimmedNonEmptyString.check(Schema.isMaxLength(100));
export const PhoneAction = Schema.Struct({
  action: Schema.Literals([
    "status",
    "snapshot",
    "screenshot",
    "tap",
    "scroll",
    "swipe",
    "type",
    "back",
    "open_app",
    "list_apps",
    "stop",
  ]),
  snapshot: Schema.optionalKey(Key),
  node: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 199 }))),
  text: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(500))),
});
export type PhoneAction = typeof PhoneAction.Type;
export const PhoneResult = Schema.Struct({
  screenshot: Schema.optionalKey(
    Schema.Struct({
      mimeType: Schema.Literal("image/jpeg"),
      data: Schema.String.check(Schema.isMaxLength(800000)),
      width: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 1600 })),
      height: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 1600 })),
    }),
  ),
  message: Schema.String.check(Schema.isMaxLength(24000)),
});
export type PhoneResult = typeof PhoneResult.Type;
export const PhoneExchange = Schema.Struct({
  threadId: ThreadId,
  lease: Key,
  kind: Schema.Literals(["start", "next", "stop"]),
  reply: Schema.optionalKey(Schema.Struct({ id: Key, ...PhoneResult.fields })),
});
export type PhoneExchange = typeof PhoneExchange.Type;
export const PhoneDelivery = Schema.Struct({
  state: Schema.Literals(["ready", "closed", "action"]),
  request: Schema.optionalKey(Schema.Struct({ id: Key, ...PhoneAction.fields })),
});
export type PhoneDelivery = typeof PhoneDelivery.Type;
