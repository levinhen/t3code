import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  isAtomCommandInterrupted,
  isAtomCommandOutcomeUnknown,
  squashAtomCommandFailure,
  type AtomCommandResult,
} from "@t3tools/client-runtime/state/runtime";
import type {
  EnvironmentId,
  ModelSelection,
  ProjectId,
  RuntimeMode,
  TaskGroupId,
  ThreadId,
} from "@t3tools/contracts";
import { designBriefMessage, designFolderName, designTitle } from "@t3tools/shared/designStudio";
import { useNavigate } from "@tanstack/react-router";
import { msg, useMessages } from "gt-react";

import type { DraftId } from "~/composerDraftStore";
import { useDraftTaskGroupForSend } from "~/hooks/useTaskGroupActions";
import { newMessageId, newThreadId } from "~/lib/utils";
import { recordBehavior } from "~/state/behaviorLog";
import { designEnvironment } from "~/state/designs";
import { waitForThreadShell } from "~/state/entities";
import { threadEnvironment } from "~/state/threads";
import { useAtomCommand } from "~/state/use-atom-command";
import { useOrchestrationCommand } from "~/state/use-orchestration-command";
import { buildThreadRouteParams } from "~/threadRoutes";
import { DEFAULT_INTERACTION_MODE } from "~/types";

import type { SideChatMessage } from "../chat/useSideChat";

/** The thread or draft `/design` is sent from. */
interface DesignSource {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
  /** The thread to hand the design back to, or null for a draft. */
  readonly threadId: ThreadId | null;
  readonly draftId: DraftId | null;
  readonly taskGroupId: TaskGroupId | null;
  readonly branch: string | null;
  readonly worktreePath: string | null;
}

/**
 * Starts a design thread with the user's brief and opens it, which shows its design page. It works
 * in the source's checkout. A draft set to a new worktree has none yet, so its design is made in
 * the project folder: it only adds one folder there. Resolves false when nothing started.
 */
export function useStartDesign(input: {
  readonly source: DesignSource | null;
  readonly readSettings: () => {
    readonly runtimeMode: RuntimeMode;
    readonly modelSelection: ModelSelection | undefined;
  };
  readonly onError: (message: string) => void;
}): ((message: SideChatMessage) => Promise<boolean>) | undefined {
  const m = useMessages();
  const navigate = useNavigate();
  const createDesign = useAtomCommand(designEnvironment.create, { reportFailure: false });
  const startTurn = useOrchestrationCommand(threadEnvironment.startTurn, { reportFailure: false });
  const draftTaskGroupForSend = useDraftTaskGroupForSend();
  const { source } = input;
  if (source === null) return undefined;
  const { environmentId } = source;
  const refuse = (result: Extract<AtomCommandResult<unknown, unknown>, { _tag: "Failure" }>) => {
    if (!isAtomCommandInterrupted(result)) {
      input.onError(
        thrownErrorMessage(squashAtomCommandFailure(result), m) ??
          m(msg("Could not start the design.")),
      );
    }
    return false;
  };
  return async ({ titleSeed, text, ...message }) => {
    const { runtimeMode, modelSelection } = input.readSettings();
    if (modelSelection === undefined) return false;
    let { taskGroupId } = source;
    if (source.draftId !== null) {
      const group = await draftTaskGroupForSend(source.draftId, environmentId);
      if (group._tag === "Failure") return refuse(group);
      taskGroupId = group.value;
    }
    const threadId = newThreadId();
    const title = designTitle(text) || titleSeed;
    const design = await createDesign({
      environmentId,
      input: {
        threadId,
        name: designFolderName(text),
        originThreadId: source.threadId,
      },
    });
    if (design._tag === "Failure") return refuse(design);
    const createdAt = new Date().toISOString();
    const turn = await startTurn({
      environmentId,
      input: {
        threadId,
        message: {
          messageId: newMessageId(),
          role: "user",
          text: designBriefMessage({ design: design.value, brief: text }),
          ...message,
        },
        modelSelection,
        titleSeed: title,
        runtimeMode,
        interactionMode: DEFAULT_INTERACTION_MODE,
        bootstrap: {
          createThread: {
            projectId: source.projectId,
            ...(taskGroupId === null ? {} : { taskGroupId }),
            title,
            modelSelection,
            runtimeMode,
            interactionMode: DEFAULT_INTERACTION_MODE,
            branch: source.branch,
            worktreePath: source.worktreePath,
            createdAt,
          },
        },
        createdAt,
      },
    });
    const threadRef = scopeThreadRef(environmentId, threadId);
    if (turn._tag === "Failure") {
      // The server may have started it before the reply was lost; a second try would make two.
      const started = isAtomCommandOutcomeUnknown(turn) && (await waitForThreadShell(threadRef));
      if (!started) return refuse(turn);
    }
    recordBehavior("design.started", { thread: threadRef });
    await waitForThreadShell(threadRef);
    await navigate({ to: "/$environmentId/$threadId", params: buildThreadRouteParams(threadRef) });
    return true;
  };
}
