import { ThreadId } from "@t3tools/contracts/baseSchemas";
import { THREAD_SHELL_RUN_COUNT_CAP, type OrchestrationV2ThreadProjection } from "@t3tools/contracts/orchestrationV2";
import * as Schema from "effect/Schema";
import type * as SqlClient from "effect/sql/SqlClient";
import type * as Statement from "effect/sql/Statement";

// Restarts, Resume, usage-limit retries and background or delegated task wake-ups carry on a
// turn rather than start a new one, so they stay out of the shell's run count.
export function countShellRuns(
  runs: OrchestrationV2ThreadProjection["runs"],
  messages: OrchestrationV2ThreadProjection["messages"],
): number {
  const automaticPromptIds = new Set(
    messages
      .filter(
        (message) =>
          message.notification !== undefined || message.delegatedCompletion !== undefined,
      )
      .map((message) => message.id),
  );
  const count = runs.filter(
    (run) =>
      run.status !== "rolled_back" &&
      !(run.status === "cancelled" && run.startedAt === null) &&
      run.usageLimitContinuationOfRunId === undefined &&
      !automaticPromptIds.has(run.userMessageId),
  ).length;
  return Math.min(count, THREAD_SHELL_RUN_COUNT_CAP);
}

type ShellRunCountRow = {
  readonly thread_id: string;
  readonly run_count: number;
};

const encodeIdList = Schema.encodeSync(Schema.fromJsonString(Schema.Array(Schema.String)));

/** Mirrors countShellRuns; `silentRun` is the shell's silent-run condition on alias `r`. */
export const selectShellRunCounts = (
  sql: SqlClient.SqlClient,
  threadIds: ReadonlyArray<ThreadId>,
  silentRun: Statement.Fragment,
) =>
  sql<ShellRunCountRow>`
    SELECT ids.value AS thread_id, (
      SELECT COUNT(*) FROM (
        SELECT 1
        FROM orchestration_v2_projection_runs r
          INDEXED BY orchestration_v2_projection_runs_thread_status_idx
        WHERE r.thread_id = ids.value
          AND r.status <> 'rolled_back'
          AND NOT (
            r.status = 'cancelled' AND json_extract(r.payload_json, '$.startedAt') IS NULL
          )
          AND json_extract(r.payload_json, '$.usageLimitContinuationOfRunId') IS NULL
          AND NOT EXISTS (
            SELECT 1 FROM orchestration_v2_projection_messages prompt
            WHERE prompt.message_id = json_extract(r.payload_json, '$.userMessageId')
              AND (
                json_extract(prompt.payload_json, '$.notification') IS NOT NULL
                OR json_extract(prompt.payload_json, '$.delegatedCompletion') IS NOT NULL
              )
          )
          AND NOT ${silentRun}
        LIMIT ${THREAD_SHELL_RUN_COUNT_CAP}
      )
    ) AS run_count
    FROM json_each(${encodeIdList(threadIds)}) ids
  `;

export const shellRunCountMap = (rows: ReadonlyArray<ShellRunCountRow>) =>
  new Map(rows.map((row) => [ThreadId.make(row.thread_id), row.run_count] as const));
