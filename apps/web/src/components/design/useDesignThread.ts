import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
  type AtomCommandResult,
} from "@t3tools/client-runtime/state/runtime";
import { useAtom } from "@effect/atom-react";
import { scopeProjectRef, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { threadKey } from "@t3tools/client-runtime/state/entities";
import {
  type EnvironmentThreadShell,
  threadRuntimeIsActive,
} from "@t3tools/client-runtime/state/models";
import { deriveWorkspaceMutationId, threadErrorText } from "@t3tools/client-runtime/state/threads";
import { AuthFilesystemWriteScope, AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ThreadContextRecord } from "@t3tools/contracts/composerContext";
import type { Design, DesignScreen, DesignStep, DesignVariantRef } from "@t3tools/contracts/designs";
import {
  formatComposerContextReference,
  threadContextRecord,
} from "@t3tools/shared/composerContextReferences";
import {
  type DesignRequest,
  designPagePath,
  designRequest,
  designRetryMessage,
  designVariantPath,
} from "@t3tools/shared/designStudio";
import { msg, useMessages } from "gt-react";

import { toastManager } from "~/components/ui/toast";
import { useWorkspaceMutationRefresh } from "~/hooks/useWorkspaceMutationRefresh";
import type { MessageResolver } from "~/i18n/messages";
import { newMessageId } from "~/lib/utils";
import { type DesignSend, designEnvironment, designSendAtom } from "~/state/designs";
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

import { applyDesign } from "../files/designFile";
import { useProjectFileQuery } from "../files/projectFilesQueryState";
import type { DesignTurn } from "./designComposer";

/** What the design thread's agent is doing. */
export type DesignAgentState =
  | { readonly type: "working" }
  /** An approval or a question, which the conversation shows. */
  | { readonly type: "asking" }
  | { readonly type: "failed"; readonly error: string }
  | { readonly type: "idle" };

/** A screen of a board, whose sub gets the user's words through the organizer's conversation. */
export interface DesignScreenRoute {
  readonly screen: DesignScreen;
  readonly organizer: EnvironmentThreadShell;
}

function reportFailure(
  result: AtomCommandResult<unknown, unknown>,
  title: string,
  m: MessageResolver,
) {
  if (result._tag !== "Failure" || isAtomCommandInterrupted(result)) return;
  toastManager.add({
    type: "error",
    title,
    description:
      thrownErrorMessage(squashAtomCommandFailure(result), m) ?? m(msg("Please try again.")),
  });
}

/** What a thread's agent is doing, counting a message that is still on its way to it. */
export function designAgentState(
  shell: EnvironmentThreadShell,
  { sending, sentAfterRun }: Pick<DesignSend, "sending" | "sentAfterRun">,
  m: MessageResolver,
): DesignAgentState {
  const latestRunId = shell.latestRun?.runId ?? null;
  const { runtime } = shell;
  if (shell.hasPendingApprovals || shell.hasPendingUserInput) return { type: "asking" };
  if (
    sending ||
    latestRunId === null ||
    latestRunId === sentAfterRun ||
    threadRuntimeIsActive(runtime)
  ) {
    return { type: "working" };
  }
  return runtime?.status === "failed"
    ? {
        type: "failed",
        error:
          runtime.lastError === null
            ? m(msg("The agent stopped early."))
            : threadErrorText(runtime.lastError, m),
      }
    : { type: "idle" };
}

/** Sends a button's message to a thread, led by the subthread it is for. False when not sent. */
export function useSendDesignMessage() {
  const m = useMessages();
  const startTurn = useOrchestrationCommand(threadEnvironment.startTurn, { reportFailure: false });
  return async (
    host: EnvironmentThreadShell,
    text: string,
    to: ThreadContextRecord | null = null,
  ) => {
    const result = await startTurn({
      environmentId: host.environmentId,
      input: {
        threadId: host.id,
        message: {
          messageId: newMessageId(),
          role: "user",
          text,
          attachments: [],
          ...(to === null ? {} : { context: { version: 1, records: [to] } }),
        },
        runtimeMode: host.runtimeMode,
        interactionMode: host.interactionMode,
        createdAt: new Date().toISOString(),
      },
    });
    reportFailure(result, m(msg("Could not send this step")), m);
    return result._tag === "Success";
  };
}

export type DesignThread = NonNullable<ReturnType<typeof useDesignThread>>;

/**
 * The thread behind a design: its folder, what its agent does, and what buttons send it. Null
 * until it loads, and while `design` is.
 */
export function useDesignThread(
  environmentId: EnvironmentId,
  design: Design | null,
  route: DesignScreenRoute | null = null,
) {
  const m = useMessages();
  const threadRef = design === null ? null : scopeThreadRef(environmentId, design.threadId);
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
  const send = useSendDesignMessage();
  const addDesignStep = useAtomCommand(designEnvironment.addStep, { reportFailure: false });
  const setDesignAside = useAtomCommand(designEnvironment.setAside, { reportFailure: false });
  const [{ sending, sentAfterRun, pageReloads }, setSend] = useAtom(
    designSendAtom(threadRef === null ? "" : threadKey(threadRef)),
  );
  const cwd = shell?.worktreePath ?? project?.workspaceRoot ?? null;
  if (design === null || threadRef === null || shell === null || cwd === null) return null;

  const { threadId } = design;
  const latestRunId = shell.latestRun?.runId ?? null;
  const agent = designAgentState(shell, { sending, sentAfterRun }, m);

  const record = async (step: DesignStep) => {
    const result = await addDesignStep({
      environmentId,
      input: { threadId, folder: design.folder, step },
    });
    reportFailure(result, m(msg("Could not save this step")), m);
    return result._tag === "Success";
  };
  /** Names the screen's sub at the start of a message to the organizer, so it goes to that sub. */
  const to =
    route === null
      ? null
      : { ...threadContextRecord(threadRef, route.screen.name), directs: true as const };
  const address = (text: string) =>
    to === null ? text : `${formatComposerContextReference(to)} ${text}`.trimEnd();
  const sendMessage = async (text: string, step?: DesignStep) => {
    setSend((current) => ({ ...current, sending: true }));
    const sent = await send(route?.organizer ?? shell, address(text), to);
    if (sent) {
      setSend((current) => ({ ...current, sentAfterRun: latestRunId }));
      if (step) await record(step);
    }
    setSend((current) => ({ ...current, sending: false }));
    return sent;
  };
  const reloadPage = () =>
    setSend((current) => ({ ...current, pageReloads: current.pageReloads + 1 }));
  return {
    threadRef,
    /** The board's screen this makes; null for a design of its own. */
    screen: route?.screen ?? null,
    /** Where the user writes to it. */
    hostRef: scopeThreadRef(environmentId, (route?.organizer ?? shell).id),
    to,
    address,
    design,
    shell,
    cwd,
    mutationId,
    agent,
    canOperate,
    canWrite,
    record,
    pageReloads,
    /** Shows the page's file again after the app itself wrote it. */
    reloadPage,
    /** Makes one variant the page. False when that failed. */
    pick: async ({ round, letter }: DesignVariantRef) => {
      const applied = await applyDesign(
        { environmentId, cwd, relativePath: designPagePath(design) },
        { _tag: "Variant", relativePath: designVariantPath(design, round, letter) },
      );
      if (!applied) return false;
      reloadPage();
      return await record({ _tag: "Pick", round, letter });
    },
    /** Moves variants to the old drafts, or back among the others. False when that failed. */
    setAside: async (variants: ReadonlyArray<DesignVariantRef>, aside: boolean) => {
      const result = await setDesignAside({
        environmentId,
        input: { threadId, folder: design.folder, variants, aside },
      });
      reportFailure(result, m(msg("Could not move these pages")), m);
      return result._tag === "Success";
    },
    /** Asks for a round or a change. False when not sent. */
    request: (request: DesignRequest) => {
      const { message, step } = designRequest(design, request);
      return sendMessage(message, step);
    },
    /** The same request for the composer to send, with what the user wrote and attached there. */
    turn: (request: DesignRequest): DesignTurn => {
      const { message, step } = designRequest(design, request);
      return {
        text: address(message),
        onSent: () => {
          setSend((current) => ({ ...current, sentAfterRun: latestRunId }));
          void record(step);
        },
      };
    },
    retry: (paths: ReadonlyArray<string>) => sendMessage(designRetryMessage(paths)),
  };
}

/** One of the design's files, read again whenever the agent may have changed it. */
export function useDesignFile(
  thread: DesignThread,
  relativePath: string,
  /** False where something else on screen already does. */
  follow = true,
) {
  const { environmentId } = thread.threadRef;
  const file = useProjectFileQuery(environmentId, thread.cwd, relativePath);
  useWorkspaceMutationRefresh({
    enabled: follow,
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
