import type { ThreadId } from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import type * as SqlClient from "effect/sql/SqlClient";

export interface ThreadTouch {
  readonly updatedAt: string;
  /** Streaming snapshots skip the bump while `updated_at` is under THREAD_TOUCH_THROTTLE_MS old. */
  readonly throttled: boolean;
}

// Rewriting payload_json rewrites every thread index built on it, and shells already hold
// updatedAt-only changes for this long, so streaming snapshots bump the thread at most this often.
const THREAD_TOUCH_THROTTLE_MS = 5_000;
const THROTTLED_TOUCH_EVENTS: ReadonlySet<string> = new Set([
  "turn-item.updated",
  "message.updated",
  "node.updated",
  "plan.updated",
  "provider-turn.updated",
  "provider-thread.updated",
  "provider-session.updated",
  "subagent.updated",
]);

/** An event's touch; a batch's touch stays throttled only while every event in it is. */
export const threadTouchFor = (
  eventType: string,
  updatedAt: string,
  batched: ThreadTouch | undefined,
): ThreadTouch => ({
  updatedAt,
  throttled: THROTTLED_TOUCH_EVENTS.has(eventType) && (batched?.throttled ?? true),
});

/** The thread's `updated_at` bump; a throttled one leaves a row bumped within the throttle window. */
export const threadTouch = (
  sql: SqlClient.SqlClient,
  threadId: ThreadId,
  { updatedAt, throttled }: ThreadTouch,
) => {
  const floorMs = throttled ? Date.parse(updatedAt) - THREAD_TOUCH_THROTTLE_MS : Number.NaN;
  return Number.isNaN(floorMs)
    ? sql`
        UPDATE orchestration_v2_projection_threads
        SET
          updated_at = ${updatedAt},
          payload_json = json_set(payload_json, '$.updatedAt', ${updatedAt})
        WHERE thread_id = ${threadId}
      `
    : sql`
        UPDATE orchestration_v2_projection_threads
        SET
          updated_at = ${updatedAt},
          payload_json = json_set(payload_json, '$.updatedAt', ${updatedAt})
        WHERE thread_id = ${threadId}
          AND (updated_at IS NULL OR updated_at <= ${DateTime.formatIso(DateTime.makeUnsafe(floorMs))})
      `;
};
