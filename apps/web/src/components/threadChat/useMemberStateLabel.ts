import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import * as DateTime from "effect/DateTime";
import { useGT, useMessages } from "gt-react";

import { usePrimarySettings } from "~/hooks/useSettings";
import { useProject, useThreadWorkspace } from "~/state/entities";
import { formatDayAwareTimestamp } from "~/timestampFormat";
import { memberActionLabel } from "./memberRun";
import type { MemberStatus } from "./memberStatus";

/** What a model is doing in a few words, or when it last answered. */
export function useMemberStateLabel(
  threadRef: ScopedThreadRef,
  status: MemberStatus | null,
): string {
  const gt = useGT();
  const m = useMessages();
  const timestampFormat = usePrimarySettings((settings) => settings.timestampFormat);
  const workspace = useThreadWorkspace(threadRef);
  const project = useProject(
    workspace === null ? null : scopeProjectRef(threadRef.environmentId, workspace.projectId),
  );
  if (status === null) return "";
  if (status.phase === "waiting") return gt`Waiting for you`;
  if (status.phase === "working")
    return (
      (status.action &&
        memberActionLabel([status.action], workspace?.worktreePath ?? project?.workspaceRoot, m)) ??
      gt`Answering`
    );
  if (status.answeredAt === null) return gt`Has not answered yet`;
  const time = formatDayAwareTimestamp(
    DateTime.formatIso(DateTime.makeUnsafe(status.answeredAt)),
    timestampFormat,
    undefined,
    undefined,
    m,
  );
  return gt`Answered ${{ time }}`;
}
