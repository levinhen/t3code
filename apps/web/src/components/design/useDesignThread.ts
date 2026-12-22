import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
  type AtomCommandResult,
} from "@t3tools/client-runtime/state/runtime";
import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { threadRuntimeIsActive } from "@t3tools/client-runtime/state/models";
import { deriveWorkspaceMutationId, threadErrorText } from "@t3tools/client-runtime/state/threads";
import {
  AuthFilesystemWriteScope,
  AuthOrchestrationOperateScope,
  type Design,
  type DesignStep,
  type ScopedThreadRef,
} from "@t3tools/contracts";
import {
  type DesignRequest,
  designRequest,
  designRetryMessage,
} from "@t3tools/shared/designStudio";
import { msg, useMessages } from "gt-react";
import { useState } from "react";

import { toastManager } from "~/components/ui/toast";
import { useWorkspaceMutationRefresh } from "~/hooks/useWorkspaceMutationRefresh";
import { newMessageId } from "~/lib/utils";
import { designEnvironment } from "~/state/designs";
import {
  useProject,
  useQuietThreadShell,
  useQuietThreadVisibleTurnItems,
  useThreadCheckpointSummaries,
} from "~/state/entities";
import { useEnvironmentScope } from "~/state/session";
import { threadEnvironment } from "~/state/threads";
import { useAtomCommand } from "~/state/use-atom-command";
import { useOrchestrationCommand } from "~/state/use-orchestration-command";

import { useProjectFileQuery } from "../files/projectFilesQueryState";

/** What the design thread's agent is doing, for a page that does not show the conversation. */
export type DesignAgentState =
  | { readonly type: "working" }
  /** An approval or a question, which only the conversation can answer. */
  | { readonly type: "asking" }
  | { readonly type: "failed"; readonly error: string }
  | { readonly type: "idle" };

export type DesignThread = NonNullable<ReturnType<typeof useDesignThread>>;

/** The thread behind a design page: its folder, what its agent does, and what buttons send it. */
export function useDesignThread(threadRef: ScopedThreadRef, design: Design) {
  const m = useMessages();
  const { environmentId, threadId } = threadRef;
  const shell = useQuietThreadShell(threadRef);
  const project = useProject(
    shell === null ? null : scopeProjectRef(environmentId, shell.projectId),
  );
  const mutationId = deriveWorkspaceMutationId(
    useQuietThreadVisibleTurnItems(threadRef),
    useThreadCheckpointSummaries(threadRef).at(-1)?.completedAt ?? null,
  );
  const canOperate = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const canWrite = useEnvironmentScope(environmentId, AuthFilesystemWriteScope);
  const startTurn = useOrchestrationCommand(threadEnvironment.startTurn, { reportFailure: false });
  const interruptTurn = useOrchestrationCommand(threadEnvironment.interruptTurn);
  const addDesignStep = useAtomCommand(designEnvironment.addStep, { reportFailure: false });
  const [sending, setSending] = useState(false);
  /** What the user is writing. Every step shares it, and whatever they ask for next takes it along. */
  const [words, setWords] = useState("");
  /** The run that was latest at the last send: until another shows up, that send is starting. */
  const [sentAfterRun, setSentAfterRun] = useState<string | null>(null);
  const cwd = shell?.worktreePath ?? project?.workspaceRoot ?? null;
  if (shell === null || cwd === null) return null;

  const latestRunId = shell.latestRun?.runId ?? null;
  const { runtime } = shell;
  const agent: DesignAgentState =
    shell.hasPendingApprovals || shell.hasPendingUserInput
      ? { type: "asking" }
      : sending ||
          latestRunId === null ||
          latestRunId === sentAfterRun ||
          threadRuntimeIsActive(runtime)
        ? { type: "working" }
        : runtime?.status === "failed"
          ? {
              type: "failed",
              error:
                runtime.lastError === null
                  ? m(msg("The agent stopped early."))
                  : threadErrorText(runtime.lastError, m),
            }
          : { type: "idle" };

  const reportFailure = (result: AtomCommandResult<unknown, unknown>, title: string) => {
    if (result._tag !== "Failure" || isAtomCommandInterrupted(result)) return;
    toastManager.add({
      type: "error",
      title,
      description:
        thrownErrorMessage(squashAtomCommandFailure(result), m) ?? m(msg("Please try again.")),
    });
  };
  const record = async (step: DesignStep) => {
    const result = await addDesignStep({ environmentId, input: { threadId, step } });
    reportFailure(result, m(msg("Could not save this step")));
    return result._tag === "Success";
  };
  const sendMessage = async (text: string, step?: DesignStep) => {
    setSending(true);
    const result = await startTurn({
      environmentId,
      input: {
        threadId,
        message: { messageId: newMessageId(), role: "user", text, attachments: [] },
        runtimeMode: shell.runtimeMode,
        interactionMode: shell.interactionMode,
        createdAt: new Date().toISOString(),
        resendUntilAnswered: true,
      },
    });
    reportFailure(result, m(msg("Could not send this step")));
    const sent = result._tag === "Success";
    if (sent) {
      setSentAfterRun(latestRunId);
      if (step) await record(step);
    }
    setSending(false);
    return sent;
  };
  return {
    threadRef,
    design,
    shell,
    cwd,
    mutationId,
    agent,
    canOperate,
    canWrite,
    words,
    setWords,
    record,
    /** Asks for a round or a change, in the user's words if there are any. False when not sent. */
    request: async (request: DesignRequest) => {
      const { message, step } = designRequest(design, { ...request, words });
      const sent = await sendMessage(message, step);
      if (sent) setWords((current) => (current === words ? "" : current));
      return sent;
    },
    retry: (paths: ReadonlyArray<string>) => sendMessage(designRetryMessage(paths)),
    stop: () => void interruptTurn({ environmentId, input: { threadId } }),
  };
}

/** One of the design's files, read again whenever the agent may have changed it. */
export function useDesignFile(thread: DesignThread, relativePath: string) {
  const { environmentId } = thread.threadRef;
  const file = useProjectFileQuery(environmentId, thread.cwd, relativePath);
  useWorkspaceMutationRefresh({
    mutationId: thread.mutationId,
    refresh: file.refresh,
    resourceKey: JSON.stringify([environmentId, thread.cwd, relativePath]),
  });
  return {
    /** The whole text; null while there is no file, or one too large to show here. */
    contents: file.data !== null && !file.data.truncated ? file.data.contents : null,
    /** Not known yet whether the file is there. */
    loading: file.data === null && file.isPending,
    refresh: file.refresh,
  };
}
