import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { isListedThreadLineage } from "@t3tools/contracts/orchestrationV2";

import { useComposerDraftStore } from "~/composerDraftStore";
import { useQuietThreadShell } from "~/state/entities";
import { type EnvironmentTaskGroupShell, useTaskGroups } from "~/state/taskGroups";

/**
 * The open task group a thread belongs to: its own or its draft's, and for a subagent its root's.
 * Undefined until the thread itself has loaded.
 */
export function useThreadTaskGroup(
  ref: ScopedThreadRef | null,
): EnvironmentTaskGroupShell | null | undefined {
  const thread = useQuietThreadShell(ref);
  const root = useQuietThreadShell(
    ref === null || thread === null || isListedThreadLineage(thread.lineage)
      ? null
      : scopeThreadRef(ref.environmentId, thread.lineage.rootThreadId),
  );
  const draftGroupId = useComposerDraftStore((store) => {
    const draft = ref === null ? null : store.getDraftSessionByRef(ref);
    return draft === null ? undefined : (draft.taskGroupId ?? null);
  });
  const groups = useTaskGroups();
  if (ref === null || (thread === null && draftGroupId === undefined)) return undefined;
  const groupId = thread?.taskGroupId ?? root?.taskGroupId ?? draftGroupId ?? null;
  return (
    groups.find(
      (group) =>
        group.environmentId === ref.environmentId &&
        group.id === groupId &&
        group.archivedAt === null,
    ) ?? null
  );
}
