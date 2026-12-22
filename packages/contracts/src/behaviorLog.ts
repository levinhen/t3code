import * as Schema from "effect/Schema";

import { ThreadId } from "./baseSchemas.ts";

/**
 * A feature use a client saves in its environment's local behavior log, for the user's own
 * analysis; nothing leaves that machine. Names are `<feature>.<action>`, and only these are kept.
 */
export const BehaviorLogEvent = Schema.Literals([
  "status_page.opened",
  "status_page.card_acted",
  "next_needs_you.jumped",
  "cross_review.requested",
  "workflows_page.opened",
  "workflows_page.run_submitted",
  "double_esc_stop.triggered",
  "default_model_swap.swapped",
  "quote_elsewhere.inserted",
  "question_digit_shortcut.picked",
  "sidebar_quick_delete.clicked",
  "context_breakdown.expanded",
  "usage_limits_card.opened",
  "recent_worktrees.picked",
  "html_preview.opened_external",
  "skills_mcp_page.action",
  "workflow_form.saved",
  "design.started",
  "design.handed_off",
]);
export type BehaviorLogEvent = typeof BehaviorLogEvent.Type;

const BEHAVIOR_LOG_DATA_MAX_KEYS = 8;
const BEHAVIOR_LOG_VALUE_MAX_CHARS = 200;

/** A few short details of the action, such as which entry point the user took. */
export const BehaviorLogData = Schema.Record(
  Schema.String.check(Schema.isMaxLength(64)),
  Schema.Union([
    Schema.String.check(Schema.isMaxLength(BEHAVIOR_LOG_VALUE_MAX_CHARS)),
    Schema.Finite,
    Schema.Boolean,
  ]),
).check(Schema.isMaxProperties(BEHAVIOR_LOG_DATA_MAX_KEYS));
export type BehaviorLogData = typeof BehaviorLogData.Type;

export const BehaviorLogRecordInput = Schema.Struct({
  event: BehaviorLogEvent,
  /** The thread the action was on, when there was one. */
  threadId: Schema.optionalKey(ThreadId),
  data: Schema.optionalKey(BehaviorLogData),
});
export type BehaviorLogRecordInput = typeof BehaviorLogRecordInput.Type;
