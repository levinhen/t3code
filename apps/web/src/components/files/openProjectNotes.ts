import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  isAtomCommandInterrupted,
  runAtomCommand,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ScopedProjectRef, ScopedThreadRef } from "@t3tools/contracts/environment";
import { getMessages, msg } from "gt-react";

import { useRightPanelStore } from "~/rightPanelStore";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { projectEnvironment } from "~/state/projects";

import { toastManager } from "../ui/toast";

/**
 * Opens the project's notes file in a thread's file panel: the current thread when it runs on the
 * project's environment, which hosts the file, or else a new thread in the project.
 */
export async function openProjectNotes(input: {
  readonly project: ScopedProjectRef;
  readonly currentThread: ScopedThreadRef | null;
  readonly startThread: (project: ScopedProjectRef) => Promise<{ threadId: ThreadId } | null>;
}): Promise<void> {
  const { project } = input;
  const result = await runAtomCommand(appAtomRegistry, projectEnvironment.ensureNotes, {
    environmentId: project.environmentId,
    input: { projectId: project.projectId },
  });
  if (result._tag === "Failure") {
    if (isAtomCommandInterrupted(result)) return;
    const m = await getMessages();
    toastManager.add({
      type: "error",
      title: m(msg("Could not open the project's notes")),
      description: thrownErrorMessage(squashAtomCommandFailure(result), m) ?? undefined,
    });
    return;
  }
  let threadRef =
    input.currentThread?.environmentId === project.environmentId ? input.currentThread : null;
  if (threadRef === null) {
    const started = await input.startThread(project);
    if (started === null) return;
    threadRef = scopeThreadRef(project.environmentId, started.threadId);
  }
  useRightPanelStore.getState().openFile(threadRef, result.value.path);
}
