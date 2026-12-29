import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
  type AtomCommandResult,
} from "@t3tools/client-runtime/state/runtime";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { useGT, useMessages } from "gt-react";

import { useStableCallback } from "../../hooks/useStableCallback";
import { recordBehavior } from "../../state/behaviorLog";
import { stackedThreadToast, toastManager } from "../ui/toast";

/** The row's quick delete: deletes at once, without the menu's confirmation. */
export function useForkSidebarQuickDelete(
  deleteThread: (threadRef: ScopedThreadRef) => Promise<AtomCommandResult<unknown, unknown>>,
) {
  const gt = useGT();
  const m = useMessages();
  return useStableCallback((threadRef: ScopedThreadRef) => {
    recordBehavior("sidebar_quick_delete.clicked", { thread: threadRef });
    void (async () => {
      const result = await deleteThread(threadRef);
      if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
        const error = squashAtomCommandFailure(result);
        toastManager.add(
          stackedThreadToast({
            type: "error",
            title: gt`Failed to delete thread`,
            description: thrownErrorMessage(error, m) ?? gt`An error occurred.`,
          }),
        );
      }
    })();
  });
}
