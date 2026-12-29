import { CommandId, MessageId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2Run } from "@t3tools/contracts/orchestrationV2";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import { isActiveRun } from "./CommandPolicy.ts";

/**
 * What a `t3_dispatch` sub given a `report` hands back with `t3_submit_output`: how it ended, and
 * what its dispatcher asked to hear, in the dispatcher's own words.
 */
export const subReportSchema = (report: string): Record<string, Schema.Json> => ({
  type: "object",
  properties: {
    status: {
      type: "string",
      enum: ["done", "partial", "blocked"],
      description:
        "done: the task is finished. partial: only some of it. blocked: you could not go on.",
    },
    report: { type: "string", description: report },
  },
  required: ["status", "report"],
  additionalProperties: false,
});

const REQUEST = "fork-sub-report-request:";

const isReportRequest = (run: OrchestrationV2Run) =>
  String(run.userMessageId).startsWith(`message:${REQUEST}`);

/**
 * The runs a task's report can come from. The original task owns the child's untagged runs; a
 * follow-up owns its tagged runs and, found by message id, the untagged run that asked it again.
 */
export const subReportRuns = (
  taskRuns: ReadonlyArray<OrchestrationV2Run>,
  childRuns: ReadonlyArray<OrchestrationV2Run>,
): ReadonlyArray<OrchestrationV2Run> => {
  if (taskRuns.length === 0) return childRuns.filter((run) => run.delegatedTaskId === undefined);
  const requests = new Set(taskRuns.map((run) => String(subReportRequest(run).messageId)));
  return [
    ...taskRuns,
    ...childRuns.filter(
      (run) => run.delegatedTaskId === undefined && requests.has(String(run.userMessageId)),
    ),
  ];
};

/**
 * The newest of a task's runs asked for data, what any of them submitted, and whether a run that
 * asked again has yet to end.
 */
export const subReportState = (runs: ReadonlyArray<OrchestrationV2Run>) => {
  const asked = runs
    .filter((run) => run.outputSchema !== undefined)
    .toSorted((left, right) => right.ordinal - left.ordinal);
  return {
    asked: asked[0],
    submitted: asked.find((run) => run.output !== undefined)?.output,
    awaiting: runs.some(
      (run) => isReportRequest(run) && (run.status === "queued" || isActiveRun(run)),
    ),
  };
};

/** The run whose turn ended without the asked-for report, unless it was already asked again. */
export const owedSubReport = (
  state: ReturnType<typeof subReportState>,
): OrchestrationV2Run | undefined =>
  state.asked === undefined || state.submitted !== undefined || isReportRequest(state.asked)
    ? undefined
    : state.asked;

/** One more turn for the report, asked once per run that owed it. */
export const subReportRequest = (owing: OrchestrationV2Run) => ({
  commandId: CommandId.make(`command:${REQUEST}${owing.id}`),
  messageId: MessageId.make(`message:${REQUEST}${owing.id}`),
  text: "Your turn ended without the report this task asked for. Submit it now. If the work is not finished, say so in `status`.",
});

/** The task's result as its parent reads it: the submitted report, or the value as JSON. */
export const subReportText = (value: Schema.Json): string =>
  Option.match(decodeSubReport(value), {
    onSome: ({ status, report }) => `Status: ${status}\n\n${report}`,
    onNone: () => JSON.stringify(value, null, 2),
  });

const decodeSubReport = Schema.decodeUnknownOption(
  Schema.Struct({ status: Schema.String, report: Schema.String }),
);
