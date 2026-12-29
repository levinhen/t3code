import { type CommandId, MessageId, ProjectId, RunId, type TaskGroupId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ChatAttachment } from "@t3tools/contracts/chatAttachment";
import type { OrchestrationV2Run, OrchestrationV2ThreadShell } from "@t3tools/contracts/orchestrationV2";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ProviderInteractionMode, RuntimeMode } from "@t3tools/contracts/providerPolicy";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";

import * as RoomThreads from "./RoomThreads.ts";
import { familyRootId, isFamilyChild } from "./threadFamilyRoom.ts";

const AT = DateTime.makeUnsafe("2026-11-30T00:00:00.000Z");

interface FakeMessage {
  readonly id: MessageId;
  readonly text: string;
  readonly attachments?: ReadonlyArray<ChatAttachment>;
  runId: RunId | null;
}

/** How the thread's provider takes a steer: not at all, by interrupting tools, or actively. */
export type FakeSteering = "none" | "interrupts-tools" | "active";

interface FakeThread {
  shell: OrchestrationV2ThreadShell;
  readonly runs: Array<OrchestrationV2Run>;
  readonly messages: Map<MessageId, FakeMessage>;
  guestShare: boolean;
  steering: FakeSteering;
  readonly steerAttachments: boolean;
  /** Steers sent into runs, by message, and what became of each. */
  readonly steers: Map<MessageId, RoomThreads.RoomSteerState>;
}

export interface ThreadOptions {
  readonly taskGroupId?: TaskGroupId | null;
  readonly runtimeMode?: RuntimeMode;
  readonly interactionMode?: ProviderInteractionMode;
  readonly worktreePath?: string | null;
  readonly model?: string;
  readonly guestShare?: boolean;
  /** Defaults to "none", so a busy member waits until idle unless a test opts in. */
  readonly steering?: FakeSteering;
  /** Whether a steer may carry files without restarting the turn; defaults to true. */
  readonly steerAttachments?: boolean;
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
  /** What the next steer's provider does with it once accepted; "refused" fails the dispatch. */
  let nextSteer: "read" | "pending" | "refused" = "read";
  let beforeNextSend: ((threadId: ThreadId) => void) | null = null;
  let ordinalSeed = 0;
  /** How many threads the service has read, by how much of each it asked for. */
  const reads = { shells: 0, rows: 0, taskLists: 0, groupLists: 0 };

  const taskThreadIds = (parentId: ThreadId) =>
    [...threads.values()]
      .filter(({ shell }) => shell.lineage.parentThreadId === parentId)
      .map(({ shell }) => shell.id);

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
    > & {
      readonly guestShare: boolean;
      readonly steering?: FakeSteering;
      readonly steerAttachments?: boolean;
    },
  ) => {
    const { guestShare, steering, steerAttachments, ...shellFields } = fields;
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
      steering: steering ?? "none",
      steerAttachments: steerAttachments ?? true,
      steers: new Map(),
    });
  };

  const service = RoomThreads.RoomThreads.of({
    getShell: (threadId) =>
      Effect.sync(() => {
        reads.shells++;
        return threads.get(threadId)?.shell ?? null;
      }),
    getThread: (threadId) =>
      Effect.sync(() => {
        reads.rows++;
        return threads.get(threadId)?.shell ?? null;
      }),
    listTaskThreadIds: (threadId) =>
      Effect.sync(() => {
        reads.taskLists++;
        return taskThreadIds(threadId);
      }),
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
        entry.messages.set(input.messageId, {
          id: input.messageId,
          text: input.text,
          attachments: input.attachments,
          runId: null,
        });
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
    steerTarget: (threadId, runId) =>
      Effect.sync(() => {
        const entry = threads.get(threadId);
        const run = entry?.runs.find((candidate) => candidate.id === runId);
        if (entry === undefined || run === undefined) return null;
        return {
          run,
          steerable: run.status === "running" && entry.steering === "active",
          acceptsAttachments: entry.steerAttachments,
        };
      }),
    steer: (input) =>
      Effect.suspend(() => {
        const entry = thread(input.threadId);
        if (accepted.has(input.commandId)) return Effect.void;
        const run = entry.runs.find((candidate) => candidate.id === input.runId);
        const outcome = nextSteer;
        nextSteer = "read";
        if (run?.status !== "running" || entry.steering !== "active" || outcome === "refused") {
          return Effect.fail(
            new RoomThreads.RoomThreadsError({
              operation: "steer",
              permanent: true,
              cause: "not steerable",
            }),
          );
        }
        accepted.set(input.commandId, 1);
        entry.messages.set(input.messageId, {
          id: input.messageId,
          text: input.text,
          attachments: input.attachments,
          runId: run.id,
        });
        entry.steers.set(input.messageId, outcome);
        return Effect.void;
      }),
    claimAttachments: (_roomId, attachments) => Effect.succeed(attachments),
    steerState: (threadId, _runId, messageId) =>
      Effect.sync(() => threads.get(threadId)?.steers.get(messageId) ?? "missing"),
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
      Effect.sync(() => {
        reads.groupLists++;
        const root = familyRootId(taskGroupId);
        if (root === null)
          return [...threads.values()]
            .filter((entry) => entry.shell.taskGroupId === taskGroupId)
            .map((entry) => entry.shell.id);
        const rootShell = threads.get(root)?.shell;
        if (rootShell === undefined) return [];
        const ids = [root];
        for (const parent of ids) {
          for (const id of taskThreadIds(parent)) {
            if (isFamilyChild(rootShell, parent, thread(id).shell)) ids.push(id);
          }
        }
        return ids;
      }),
    getGroup: (taskGroupId) =>
      Effect.sync(() => {
        const root = familyRootId(taskGroupId);
        if (root === null) return groups.get(taskGroupId) ?? null;
        const shell = threads.get(root)?.shell;
        return shell === undefined
          ? null
          : {
              title: shell.title,
              archivedAt: shell.archivedAt === null ? null : DateTime.formatIso(shell.archivedAt),
            };
      }),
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
        steering: options.steering ?? "none",
        steerAttachments: options.steerAttachments ?? true,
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
    /** The next steer is refused at dispatch, or accepted but left unread until its run ends. */
    nextSteer: (outcome: "pending" | "refused") => {
      nextSteer = outcome;
    },
    /** The provider reads a steer it held, or drops it (Stop, or a turn that ended first). */
    settleSteer: (threadId: ThreadId, messageId: MessageId, state: "read" | "cancelled") => {
      thread(threadId).steers.set(messageId, state);
    },
    /** Steers the thread got, oldest first. */
    steers: (threadId: ThreadId) =>
      [...thread(threadId).steers.entries()].map(([messageId, state]) => ({
        messageId,
        state,
        text: thread(threadId).messages.get(messageId)?.text ?? "",
      })),
    setSteering: (threadId: ThreadId, steering: FakeSteering) => {
      thread(threadId).steering = steering;
    },
    /** Runs just before the next room delivery reaches its thread, as a user typing then would. */
    beforeNextSend: (hook: (threadId: ThreadId) => void) => {
      beforeNextSend = hook;
    },
    shell: (threadId: ThreadId) => thread(threadId).shell,
    /** The reads this effect makes. */
    countReads: <A, E, R>(effect: Effect.Effect<A, E, R>) =>
      Effect.suspend(() => {
        const before = { ...reads };
        return Effect.map(effect, (value) => ({
          value,
          reads: {
            shells: reads.shells - before.shells,
            rows: reads.rows - before.rows,
            taskLists: reads.taskLists - before.taskLists,
            groupLists: reads.groupLists - before.groupLists,
          },
        }));
      }),
    run: (threadId: ThreadId, runId: RunId) =>
      thread(threadId).runs.find((run) => run.id === runId),
    activeRun: (threadId: ThreadId) =>
      thread(threadId).runs.find((run) => run.status === "running") ?? null,
    /** Files each room delivery the thread received came with, oldest first. */
    deliveredAttachments: (threadId: ThreadId) =>
      [...thread(threadId).messages.values()]
        .filter((message) => message.id.startsWith("message:room:"))
        .map((message) => (message.attachments ?? []).map((attachment) => attachment.name)),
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
