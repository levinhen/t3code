import { useDraggable } from "@dnd-kit/core";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { asLaunchingThread } from "@t3tools/client-runtime/state/thread-inbox";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import type { ComponentProps } from "react";

import { useQuietThreadShell } from "../../state/entities";
import { useEnvironmentScope } from "../../state/session";
import { useForkCoveredRowBag } from "./forkSidebarRowParts";
import { SidebarThreadRow } from "./SidebarThreadRow";

/**
 * A row inside a task group. The group owns its order, so the row drags freely instead of
 * sorting; the list's sortable strategy only arranges top-level rows.
 */
export function DraggableThreadRow(
  props: Omit<ComponentProps<typeof SidebarThreadRow>, "sortable"> & {
    sortableId: string;
    sortableDisabled: boolean;
    contextDrag: boolean;
  },
) {
  const { sortableId, sortableDisabled, contextDrag, ...rowProps } = props;
  const canOperateThread = useEnvironmentScope(
    rowProps.thread.environmentId,
    AuthOrchestrationOperateScope,
  );
  const {
    listeners,
    setNodeRef,
    transform,
    isDragging: rawIsDragging,
  } = useDraggable({ id: sortableId, disabled: sortableDisabled || !canOperateThread });
  const isDragging = rawIsDragging && !contextDrag;
  const bag = useForkCoveredRowBag(
    {
      listeners,
      setNodeRef,
      transform: isDragging ? transform : null,
      transition: undefined,
      isDragging,
    },
    { sortableId, thread: rowProps.thread, canOperateThread, contextDrag },
  );
  // As SortableThreadRow: the live shell re-renders only this row while it streams.
  const liveThread = useQuietThreadShell(
    scopeThreadRef(rowProps.thread.environmentId, rowProps.thread.id),
  );
  const thread =
    liveThread === null
      ? rowProps.thread
      : rowProps.thread.runtime !== null
        ? asLaunchingThread(liveThread)
        : liveThread;
  return <SidebarThreadRow key={rowProps.variant} {...rowProps} thread={thread} sortable={bag} />;
}
