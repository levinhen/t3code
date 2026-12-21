import * as Schema from "effect/Schema";

import {
  IsoDateTime,
  PositiveInt,
  ProjectId,
  RunId,
  TaskGroupId,
  ThreadId,
  TrimmedNonEmptyString,
} from "./baseSchemas.ts";

/** An item is a reminder of work to start; the thread started from it holds the work. */
export const BACKLOG_ITEM_MAX_CHARS = 4_000;

export const BacklogItemId = TrimmedNonEmptyString.pipe(Schema.brand("BacklogItemId"));
export type BacklogItemId = typeof BacklogItemId.Type;

/** Work the user means to start later, kept until they start or remove it. */
export const BacklogItem = Schema.Struct({
  id: BacklogItemId,
  text: TrimmedNonEmptyString,
  projectId: ProjectId,
  taskGroupId: Schema.NullOr(TaskGroupId),
  /** The thread it came from, such as one whose next step the user put off. */
  sourceThreadId: Schema.NullOr(ThreadId),
  createdAt: IsoDateTime,
  /** When the item comes back to remind the user. Servers from before reminders omit it. */
  remindAt: Schema.optionalKey(Schema.NullOr(IsoDateTime)),
});
export type BacklogItem = typeof BacklogItem.Type;

export const BacklogAddInput = Schema.Struct({
  text: TrimmedNonEmptyString.check(Schema.isMaxLength(BACKLOG_ITEM_MAX_CHARS)),
  projectId: ProjectId,
  taskGroupId: Schema.optionalKey(Schema.NullOr(TaskGroupId)),
  sourceThreadId: Schema.optionalKey(Schema.NullOr(ThreadId)),
  remindAt: Schema.optionalKey(Schema.NullOr(IsoDateTime)),
});
export type BacklogAddInput = typeof BacklogAddInput.Type;

/** Sets when the item reminds the user, or clears it with null. */
export const BacklogSetReminderInput = Schema.Struct({
  id: BacklogItemId,
  remindAt: Schema.NullOr(IsoDateTime),
});
export type BacklogSetReminderInput = typeof BacklogSetReminderInput.Type;

export const BacklogSetReminderResult = Schema.Struct({
  /** The item as changed; null when it was already gone. */
  item: Schema.NullOr(BacklogItem),
});
export type BacklogSetReminderResult = typeof BacklogSetReminderResult.Type;

export const BacklogRemoveInput = Schema.Struct({ id: BacklogItemId });
export type BacklogRemoveInput = typeof BacklogRemoveInput.Type;

export const BacklogRemoveResult = Schema.Struct({
  /** The item it removed, for undo; null when it was already gone. */
  item: Schema.NullOr(BacklogItem),
});
export type BacklogRemoveResult = typeof BacklogRemoveResult.Type;

/** Every item, newest first. */
export const BacklogSnapshot = Schema.Struct({ items: Schema.Array(BacklogItem) });
export type BacklogSnapshot = typeof BacklogSnapshot.Type;

export class BacklogError extends Schema.TaggedError<BacklogError>()("BacklogError", {
  reason: Schema.Literals(["unknown-project", "invalid-time", "unavailable"]),
  cause: Schema.optional(Schema.Defect()),
}) {
  override get message(): string {
    return this.reason === "unknown-project"
      ? "The project was not found."
      : this.reason === "invalid-time"
        ? "The reminder time is not a valid date."
        : "The backlog is unavailable.";
  }
}

/**
 * Next steps an agent offered (`suggest_next_steps`) for a thread's latest run, which nobody
 * dismissed or put off. A thread is waiting to be continued while its latest run is `runId`.
 */
export const NextStepOffer = Schema.Struct({
  threadId: ThreadId,
  runId: RunId,
  /** The first step, as the status board shows it. */
  prompt: Schema.String,
  stepCount: PositiveInt,
});
export type NextStepOffer = typeof NextStepOffer.Type;

export const NextStepOffersSnapshot = Schema.Struct({ offers: Schema.Array(NextStepOffer) });
export type NextStepOffersSnapshot = typeof NextStepOffersSnapshot.Type;
