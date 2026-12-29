import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2DomainEvent, OrchestrationV2Subagent } from "@t3tools/contracts/orchestrationV2";
import type * as DateTime from "effect/DateTime";

/** The wake group `t3_dispatch` gives a sub the agent names none for: all such subs of one turn. */
export const DEFAULT_WAKE_GROUP = "default";

const isFinished = (status: OrchestrationV2Subagent["status"]) =>
  status === "completed" ||
  status === "failed" ||
  status === "cancelled" ||
  status === "interrupted";

const sameWakeGroup = (task: OrchestrationV2Subagent) => (other: OrchestrationV2Subagent) =>
  other.id !== task.id &&
  other.origin === "app_owned" &&
  task.wakeGroup !== undefined &&
  other.runId === task.runId &&
  other.wakeGroup === task.wakeGroup;

/**
 * A completed task whose wake waits for a task of its wake group that is still working. A task
 * that failed or was stopped wakes the parent at once, so it can retry or redirect it.
 */
export const heldForWakeGroup = (
  task: OrchestrationV2Subagent,
  tasks: ReadonlyArray<OrchestrationV2Subagent>,
): boolean =>
  task.wakeGroup !== undefined &&
  task.status === "completed" &&
  tasks.some((other) => sameWakeGroup(task)(other) && !isFinished(other.status));

/**
 * Finished tasks of the wake group whose results waited for this one, the last to finish. A
 * settled_only task still waits for its spawning run while that run is live.
 */
export const releasedByWakeGroup = (
  task: OrchestrationV2Subagent,
  tasks: ReadonlyArray<OrchestrationV2Subagent>,
  parentIsLive: boolean,
): ReadonlyArray<OrchestrationV2Subagent> =>
  tasks.filter(
    (other) =>
      sameWakeGroup(task)(other) &&
      isFinished(other.status) &&
      other.completionDelivery?.state === "pending" &&
      (!parentIsLive || other.completionWake === "always"),
  );

/** The task updates that claim released results for the wake that now carries them. */
export const releasedWakeGroupEvents = (
  threadId: ThreadId,
  released: ReadonlyArray<OrchestrationV2Subagent> | undefined,
  occurredAt: DateTime.Utc,
): ReadonlyArray<Omit<OrchestrationV2DomainEvent, "id">> =>
  (released ?? []).map((task) => ({
    type: "subagent.updated" as const,
    threadId,
    ...(task.runId === null ? {} : { runId: task.runId }),
    nodeId: task.id,
    driver: task.driver,
    providerInstanceId: task.providerInstanceId,
    occurredAt,
    payload: task,
  }));
