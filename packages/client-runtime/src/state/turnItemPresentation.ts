import {
  ORCHESTRATION_V2_WORKSPACE_PREPARATION_FAILURE_CODE,
  type OrchestrationV2Run,
  type OrchestrationV2TurnItem,
} from "@t3tools/contracts/orchestrationV2";
import { WORKTREE_HANDOFF_NOTICE } from "@t3tools/contracts/worktreeMcp";
import { isT3McpTool } from "@t3tools/shared/t3McpToolPresentation";
import { msg, type M } from "gt-i18n";

import { isWorktreeContinuation } from "../userMessage.ts";
import { browserCompletionTool } from "../work-log/toolPresentation.ts";
import { worktreeHandoffNeedsAttention } from "../t3ToolSummary.ts";
import type { ThreadHistoryRow } from "./threadHistoryMerge.ts";
import type { ThreadStructureTurnItem } from "./models.ts";

const WORKSPACE_PREPARATION_INPUT = "Preparing workspace";

export function turnItemIsWorkspacePreparation(item: OrchestrationV2TurnItem): boolean {
  return (
    (item.type === "command_execution" && item.input === WORKSPACE_PREPARATION_INPUT) ||
    (item.status === "cancelled" &&
      (item.type === "run_interrupt_request" ||
        item.type === "run_interrupt_result" ||
        (item.type === "error" &&
          item.failure.code === ORCHESTRATION_V2_WORKSPACE_PREPARATION_FAILURE_CODE)))
  );
}

/** A reply the provider withdrew after a retry replaced it; it has nothing to show. */
export function turnItemIsWithdrawnReply(item: OrchestrationV2TurnItem): boolean {
  return (
    item.type === "assistant_message" &&
    item.status === "cancelled" &&
    item.text.length === 0 &&
    !item.attachments?.length
  );
}

/** Next steps have a card, and a worktree switch has one system notification. */
export function presentTimelineRow(row: ThreadHistoryRow, resolve: M): ThreadHistoryRow | null {
  const { item } = row;
  if (item.type === "assistant_message") {
    const completion = browserCompletionTool(item);
    return completion ? { ...row, item: completion } : row;
  }
  if (item.type === "dynamic_tool") {
    if (isT3McpTool(item.toolName, "suggest_next_steps")) return null;
    if (isT3McpTool(item.toolName, "t3_design_review") && item.status !== "failed") return null;
    // A successful switch can interrupt the call when it detaches the old session.
    if (
      isT3McpTool(item.toolName, "t3_worktree_handoff") &&
      item.status !== "failed" &&
      item.status !== "cancelled" &&
      item.toolNonExecutionKind === undefined &&
      !worktreeHandoffNeedsAttention(item.output)
    )
      return null;
  }

  const currentHandoff =
    item.type === "notification" &&
    item.source.kind === "system" &&
    item.outcome === "updated" &&
    item.summary === WORKTREE_HANDOFF_NOTICE;
  const legacyHandoff =
    item.type === "user_message" && isWorktreeContinuation(item.messageId, item);
  if (!currentHandoff && !legacyHandoff) return row;
  return {
    ...row,
    item: {
      ...item,
      type: "notification",
      source: { kind: "system" },
      outcome: "updated",
      summary: resolve(msg("Switched to a new worktree")),
    },
  };
}

export function workspacePreparationRetryRunIds(
  runs: ReadonlyArray<
    Pick<OrchestrationV2Run, "id" | "status" | "startedAt" | "workspacePreparation">
  >,
  items: ReadonlyArray<ThreadStructureTurnItem>,
): ReadonlySet<OrchestrationV2Run["id"]> {
  const stoppedRuns = new Map<OrchestrationV2Run["id"], "failed" | "interrupted">();
  for (const run of runs) {
    if (run.workspacePreparation === undefined) continue;
    if (
      run.status === "failed" ||
      (run.status === "interrupted" &&
        run.startedAt === null &&
        run.workspacePreparation.type === "worktree")
    ) {
      stoppedRuns.set(run.id, run.status);
    }
  }
  const retryable = new Set<OrchestrationV2Run["id"]>();
  if (stoppedRuns.size === 0) return retryable;
  for (const item of items) {
    if (item.runId === null) continue;
    const runStatus = stoppedRuns.get(item.runId);
    if (
      (runStatus === "failed" &&
        item.type === "error" &&
        item.status === "failed" &&
        item.failure.code === ORCHESTRATION_V2_WORKSPACE_PREPARATION_FAILURE_CODE) ||
      (runStatus === "interrupted" &&
        item.type === "command_execution" &&
        item.input === WORKSPACE_PREPARATION_INPUT &&
        item.status === "interrupted")
    ) {
      retryable.add(item.runId);
    }
  }
  return retryable;
}
