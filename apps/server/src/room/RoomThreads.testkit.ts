import {
  type CommandId,
  MessageId,
  type OrchestrationV2Run,
  type OrchestrationV2ThreadShell,
  ProjectId,
  type ProviderInteractionMode,
  ProviderInstanceId,
  RunId,
  type RuntimeMode,
  type TaskGroupId,
  ThreadId,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";

import * as RoomThreads from "./RoomThreads.ts";

const AT = DateTime.makeUnsafe("2026-11-30T00:00:00.000Z");

interface FakeMessage {
  readonly id: MessageId;
  readonly text: string;
  runId: RunId | null;
}

interface FakeThread {
  shell: OrchestrationV2ThreadShell;
  readonly runs: Array<OrchestrationV2Run>;
  readonly messages: Map<MessageId, FakeMessage>;
  guestShare: boolean;
}

export interface ThreadOptions {
  readonly taskGroupId?: TaskGroupId | null;
  readonly runtimeMode?: RuntimeMode;
  readonly interactionMode?: ProviderInteractionMode;
  readonly worktreePath?: string | null;
  readonly model?: string;
  readonly guestShare?: boolean;
}

/**
 * Threads that run one turn at a time: a message starts a run when the thread is idle and queues
 * behind it otherwise. Tests finish, restart and stop runs by hand.
 */
export function makeFakeRoomThreads() {
  const threads = new Map<ThreadId, FakeThread>();
  const groups = new Map<TaskGroupId, { title: string; archivedAt: string | null }>();
  const accepted = new Map<CommandId, number>();
  let failNextSend = false;
  let beforeNextSend: ((threadId: ThreadId) => void) | null = null;
  let ordinalSeed = 0;

  const thread = (threadId: ThreadId) => {
    const found = threads.get(threadId);
    if (found === undefined) throw new Error(`No fake thread ${threadId}`);
    return found;
  };

  const refresh = (entry: FakeThread) => {
    const active = entry.runs.find((run) => run.status === "running");
    const latest = entry.runs.at(-1);
    entry.shell = {
      ...entry.shell,
      activeRunId: active?.id ?? null,
      latestRunId: latest?.id ?? null,
      status: latest?.status ?? "idle",
    };
  };

  const startNext = (entry: FakeThread) => {
    if (entry.runs.some((run) => run.status === "running")) return;
    const index = entry.runs.findIndex((run) => run.status === "queued");
    if (index >= 0) {
      entry.runs[index] = { ...entry.runs[index]!, status: "running", startedAt: AT };
    }
  };

  const addRun = (
    entry: FakeThread,
    messageId: MessageId,
    fields: Partial<OrchestrationV2Run> = {},
  ): OrchestrationV2Run => {
    const busy = entry.runs.some((run) => run.status === "running" || run.status === "queued");
    const run: OrchestrationV2Run = {
      id: RunId.make(`run-${++ordinalSeed}`),
      threadId: entry.shell.id,
      ordinal: ordinalSeed,
      providerInstanceId: entry.shell.providerInstanceId,
      modelSelection: entry.shell.modelSelection,
      providerThreadId: null,
      userMessageId: messageId,
      rootNodeId: null,
      activeAttemptId: null,
      status: busy ? "queued" : "running",
      requestedAt: AT,
      startedAt: busy ? null : AT,
      completedAt: null,
      checkpointId: null,
      contextHandoffId: null,
      ...fields,
    };
    entry.runs.push(run);
    const message = entry.messages.get(messageId);
    if (message !== undefined) message.runId = run.id;
    refresh(entry);
    return run;
  };

  const insertThread = (
    threadId: ThreadId,
    fields: Pick<
      OrchestrationV2ThreadShell,
      | "projectId"
      | "title"
      | "modelSelection"
      | "runtimeMode"
      | "interactionMode"
      | "branch"
      | "worktreePath"
      | "taskGroupId"
    > & { readonly guestShare: boolean },
  ) => {
    const { guestShare, ...shellFields } = fields;
    threads.set(threadId, {
      shell: {
        ...shellFields,
        id: threadId,
        providerInstanceId: fields.modelSelection.instanceId,
        createdBy: "user",
        creationSource: "web",
        activeProviderThreadId: null,
        lineage: { rootThreadId: threadId, parentThreadId: null, relationshipToParent: null },
        forkedFrom: null,
        latestRunId: null,
        activeRunId: null,
        status: "idle",
        pendingRuntimeRequest: null,
        latestVisibleMessage: null,
        latestUserMessageAt: null,
        hasActionableProposedPlan: false,
        itemCount: 0,
        visibleItemCount: 0,
        createdAt: AT,
        updatedAt: AT,
        archivedAt: null,
        settledOverride: null,
        settledAt: null,
        deletedAt: null,
      },
      runs: [],
      messages: new Map(),
      guestShare,
    });
  };

  const service = RoomThreads.RoomThreads.of({
    getShell: (threadId) => Effect.sync(() => threads.get(threadId)?.shell ?? null),
    getRuns: (threadId, input) =>
      Effect.sync(() => {
        const runs = threads.get(threadId)?.runs ?? [];
        const latest = runs.slice(-input.latest);
        const named = runs.filter((run) => input.runIds?.includes(run.id) && !latest.includes(run));
        return [...named, ...latest];
      }),
    getMessageRun: (threadId, messageId) =>
      Effect.sync(() => {
        const entry = threads.get(threadId);
        const message = entry?.messages.get(messageId);
        if (entry === undefined || message === undefined) return { found: false, run: null };
        return {
          found: true,
          run: entry.runs.find((run) => run.id === message.runId) ?? null,
        };
      }),
    anyCompaction: (threadId, runIds) =>
      Effect.sync(() => {
        const entry = threads.get(threadId);
        return (
          entry?.runs.some(
            (run) =>
              runIds.includes(run.id) && entry.messages.get(run.userMessageId)?.text === "/compact",
          ) ?? false
        );
      }),
    send: (input) =>
      Effect.suspend(() => {
        if (failNextSend) {
          failNextSend = false;
          return Effect.fail(
            new RoomThreads.RoomThreadsError({
              operation: "send",
              permanent: false,
              cause: "flaky",
            }),
          );
        }
        const hook = beforeNextSend;
        beforeNextSend = null;
        hook?.(input.threadId);
        const entry = threads.get(input.threadId);
        if (entry === undefined || entry.shell.archivedAt !== null) {
          return Effect.fail(
            new RoomThreads.RoomThreadsError({ operation: "send", permanent: true, cause: "gone" }),
          );
        }
        if (accepted.has(input.commandId)) return Effect.void;
        accepted.set(input.commandId, 1);
        entry.messages.set(input.messageId, { id: input.messageId, text: input.text, runId: null });
        addRun(entry, input.messageId);
        return Effect.void;
      }),
    createThread: (input) =>
      Effect.sync(() => {
        if (accepted.has(input.commandId)) return;
        accepted.set(input.commandId, 1);
        const { commandId: _commandId, threadId, ...fields } = input;
        insertThread(threadId, { ...fields, guestShare: false });
      }),
    interrupt: (input) =>
      Effect.sync(() => {
        const entry = thread(input.threadId);
        const index = entry.runs.findIndex((run) => run.id === input.runId);
        const run = entry.runs[index];
        if (run === undefined) return;
        if (run.status === "running") {
          entry.runs[index] = { ...run, status: "interrupted", completedAt: AT };
        } else if (run.status === "queued") {
          entry.runs[index] = { ...run, status: "cancelled", completedAt: AT };
        }
        startNext(entry);
        refresh(entry);
      }),
    hasGuestShare: (threadId) => Effect.sync(() => threads.get(threadId)?.guestShare ?? false),
    closeGuestShare: (input) =>
      Effect.sync(() => {
        thread(input.threadId).guestShare = false;
      }),
    listGroupThreadIds: (taskGroupId) =>
      Effect.sync(() =>
        [...threads.values()]
          .filter((entry) => entry.shell.taskGroupId === taskGroupId)
          .map((entry) => entry.shell.id),
      ),
    getGroup: (taskGroupId) => Effect.sync(() => groups.get(taskGroupId) ?? null),
    touchGroup: () => Effect.void,
    signals: Stream.empty,
  });

  const fake = {
    layer: Layer.succeed(RoomThreads.RoomThreads, service),
    addGroup: (taskGroupId: TaskGroupId, title: string) => {
      groups.set(taskGroupId, { title, archivedAt: null });
    },
    archiveGroup: (taskGroupId: TaskGroupId) => {
      const group = groups.get(taskGroupId);
      if (group !== undefined) group.archivedAt = "2026-11-30T01:00:00.000Z";
    },
    addThread: (id: string, options: ThreadOptions = {}) => {
      const threadId = ThreadId.make(id);
      const instance = ProviderInstanceId.make(
        options.model?.startsWith("claude") ? "claude" : "codex",
      );
      insertThread(threadId, {
        projectId: ProjectId.make("project"),
        title: id,
        modelSelection: { instanceId: instance, model: options.model ?? "gpt-6.2" },
        runtimeMode: options.runtimeMode ?? "full-access",
        interactionMode: options.interactionMode ?? "default",
        branch: null,
        worktreePath: options.worktreePath ?? null,
        taskGroupId: options.taskGroupId ?? null,
        guestShare: options.guestShare ?? false,
      });
      return threadId;
    },
    setShell: (threadId: ThreadId, fields: Partial<OrchestrationV2ThreadShell>) => {
      const entry = thread(threadId);
      entry.shell = { ...entry.shell, ...fields };
    },
    /** The user types in the member's own thread. */
    userTurn: (threadId: ThreadId, text: string) => {
      const entry = thread(threadId);
      const id = MessageId.make(`user:${threadId}:${++ordinalSeed}`);
      entry.messages.set(id, { id, text, runId: null });
      return addRun(entry, id);
    },
    /** The thread's running turn ends, and the next queued one starts. */
    finish: (threadId: ThreadId) => {
      const entry = thread(threadId);
      const index = entry.runs.findIndex((run) => run.status === "running");
      if (index >= 0) {
        entry.runs[index] = { ...entry.runs[index]!, status: "completed", completedAt: AT };
      }
      startNext(entry);
      refresh(entry);
    },
    /** A server update hands the running turn to a continuation run. */
    restartContinuation: (threadId: ThreadId) => {
      const entry = thread(threadId);
      const index = entry.runs.findIndex((run) => run.status === "running");
      const previous = entry.runs[index]!;
      entry.runs[index] = { ...previous, status: "interrupted", completedAt: AT };
      const id = MessageId.make(`continue:${previous.id}`);
      entry.messages.set(id, { id, text: "Continue.", runId: null });
      return addRun(entry, id, { restartContinuationOfRunId: previous.id });
    },
    cancelQueued: (threadId: ThreadId) => {
      const entry = thread(threadId);
      const index = entry.runs.findIndex((run) => run.status === "queued");
      if (index >= 0) {
        entry.runs[index] = { ...entry.runs[index]!, status: "cancelled", completedAt: AT };
      }
      refresh(entry);
    },
    failNextSend: () => {
      failNextSend = true;
    },
    /** Runs just before the next room delivery reaches its thread, as a user typing then would. */
    beforeNextSend: (hook: (threadId: ThreadId) => void) => {
      beforeNextSend = hook;
    },
    shell: (threadId: ThreadId) => thread(threadId).shell,
    run: (threadId: ThreadId, runId: RunId) =>
      thread(threadId).runs.find((run) => run.id === runId),
    activeRun: (threadId: ThreadId) =>
      thread(threadId).runs.find((run) => run.status === "running") ?? null,
    /** Room deliveries the thread received, oldest first. */
    deliveries: (threadId: ThreadId) =>
      [...thread(threadId).messages.values()].filter((message) =>
        message.id.startsWith("message:room:"),
      ),
    acceptedCount: () => accepted.size,
    guestShare: (threadId: ThreadId) => thread(threadId).guestShare,
  };
  return fake;
}
