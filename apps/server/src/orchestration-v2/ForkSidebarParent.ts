import {
  normalizeThreadSidebarParent,
  type OrchestrationV2AppThread,
  type ThreadId,
  type ThreadSidebarParent,
} from "@t3tools/contracts";
import type * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";

const invalidSidebarParent = (candidate: OrchestrationV2AppThread) =>
  candidate.deletedAt !== null ||
  candidate.archivedAt !== null ||
  candidate.lineage.sideChat === true ||
  candidate.lineage.workflowStep === true;

/** Fails with `reject()` when the thread cannot move under `parent`, or the move would make a cycle. */
export const checkSidebarParent = Effect.fnUntraced(function* <E, EFind>(
  thread: OrchestrationV2AppThread,
  parent: ThreadSidebarParent,
  deps: {
    readonly findThread: (
      threadId: ThreadId,
    ) => Effect.Effect<OrchestrationV2AppThread | null, EFind>;
    readonly reject: () => E;
  },
): Effect.fn.Return<void, E | EFind> {
  if (invalidSidebarParent(thread)) return yield* Effect.fail(deps.reject());
  if (parent.kind !== "thread") return;
  const seen = new Set([thread.id]);
  let parentId: ThreadId | null = parent.threadId;
  while (parentId !== null) {
    if (seen.has(parentId)) return yield* Effect.fail(deps.reject());
    seen.add(parentId);
    const candidate: OrchestrationV2AppThread | null = yield* deps.findThread(parentId);
    if (candidate === null || invalidSidebarParent(candidate)) {
      if (parentId === parent.threadId) return yield* Effect.fail(deps.reject());
      break;
    }
    parentId =
      candidate.sidebarParent?.kind === "thread"
        ? candidate.sidebarParent.threadId
        : candidate.sidebarParent?.kind === "top_level"
          ? null
          : candidate.lineage.relationshipToParent === "subagent"
            ? candidate.lineage.parentThreadId
            : null;
  }
});

export function withSidebarParent(
  thread: OrchestrationV2AppThread,
  parent: ThreadSidebarParent,
  now: DateTime.Utc,
): OrchestrationV2AppThread {
  return {
    ...thread,
    sidebarParent: normalizeThreadSidebarParent(thread, parent),
    ...(parent.kind === "thread"
      ? {
          pinnedAt: null,
          pinOrderKey: null,
          activeOrderKey: null,
          snoozedAt: null,
          snoozedUntil: null,
          ...(thread.settledOverride === "settled"
            ? {
                settledOverride: "active" as const,
                settledAt: null,
                unsettledAt: now,
              }
            : {}),
        }
      : {}),
  };
}
