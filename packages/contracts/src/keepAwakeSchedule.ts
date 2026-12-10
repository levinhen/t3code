import * as Schema from "effect/Schema";

export const MAX_KEEP_AWAKE_WINDOWS = 4;

const TimeOfDay = Schema.String.check(Schema.isPattern(/^([01]\d|2[0-3]):[0-5]\d$/));

/** A daily range in the server machine's local time. An end at or before the start runs past midnight, so equal ends cover the whole day. */
export const KeepAwakeWindow = Schema.Struct({ start: TimeOfDay, end: TimeOfDay });
export type KeepAwakeWindow = typeof KeepAwakeWindow.Type;

export const KeepAwakeSchedule = Schema.Array(KeepAwakeWindow).check(
  Schema.isMaxLength(MAX_KEEP_AWAKE_WINDOWS),
);
