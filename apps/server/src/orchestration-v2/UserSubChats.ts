import { type NodeId, type RunId, CommandId, type ThreadId } from "@t3tools/contracts/baseSchemas";
import { isListedThreadLineage, type OrchestrationV2Command, type OrchestrationV2ConversationMessage, type OrchestrationV2DomainEvent, type OrchestrationV2Run, type OrchestrationV2Subagent, type OrchestrationV2ThreadShell, parseCompactCommand } from "@t3tools/contracts/orchestrationV2";
import { derive } from "@t3tools/provider-core/server/IdAllocator";
import { designMessageGist } from "@t3tools/shared/designStudio";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import type * as SqlClient from "effect/sql/SqlClient";

import type { ProjectionStoreV2Shape } from "./ProjectionStore.ts";
import { cancelledBeforeStart } from "./RestartBackgroundNote.ts";

/**
 * What the user says to a sub on the sub's own page once its task is done. The answer wakes no
 * one: the agent that started the sub reads the exchange in the context of its next turn, unless
 * the sub told it already.
 */

type MessageCommand = Extract<OrchestrationV2Command, { readonly type: "message.dispatch" }>;
type Store = Pick<ProjectionStoreV2Shape, "getThreadRecords">;

export const isUserSubChat = (
  task: Pick<OrchestrationV2Subagent, "origin" | "createdBy" | "runId" | "completionDelivery">,
): boolean =>
  task.origin === "app_owned" &&
  task.createdBy === "user" &&
  task.runId !== null &&
  task.completionDelivery?.state === "disposed";

/**
 * What a follow-up task differs in when the user's own talk with the sub starts it. A typed
 * message always does. An answer to the sub's question, a continued run and a wake go on with
 * whatever they continue, which can be work the parent's agent waits on.
 */
export const userSubChatFields = Effect.fnUntraced(function* (
  command: MessageCommand,
  run: OrchestrationV2Run,
  original: OrchestrationV2Subagent,
  wokenTaskId: NodeId | undefined,
  store: Store,
) {
  if (yield* startsUserSubChat(command, run, original.threadId, wokenTaskId, store))
    return {
      createdBy: "user",
      completionDelivery: { state: "disposed", observedByRunId: null },
      // A result nobody waits for must not hold back the others in its group.
      wakeGroup: undefined,
    } satisfies Partial<OrchestrationV2Subagent>;
  return command.createdBy === "user" ? { createdBy: original.createdBy } : {};
});

const startsUserSubChat = Effect.fnUntraced(function* (
  command: MessageCommand,
  run: OrchestrationV2Run,
  parentThreadId: ThreadId,
  wokenTaskId: NodeId | undefined,
  store: Store,
) {
  const continuedRunId = command.manualContinuationOfRunId ?? command.usageLimitContinuationOfRunId;
  const answersQuestion = command.messageId.startsWith("async-answer:");
  if (command.notification === undefined && continuedRunId === undefined && !answersQuestion)
    return command.createdBy === "user";
  let taskId = wokenTaskId;
  if (command.notification === undefined) {
    const { runs } = yield* store.getThreadRecords(run.threadId, ["runs"]);
    taskId = runs
      .toSorted((a, b) => b.ordinal - a.ordinal)
      .find((row) =>
        continuedRunId === undefined ? row.ordinal < run.ordinal : row.id === continuedRunId,
      )?.delegatedTaskId;
  }
  if (taskId === undefined) return false;
  const { subagents } = yield* store.getThreadRecords(parentThreadId, ["subagents"], {
    subagentIds: [taskId],
  });
  return subagents.some(isUserSubChat);
});

/**
 * An agent's message that joined a run the user started is work that agent waits on, so the
 * run's answer wakes the parent after all.
 */
export const claimUserSubChat = Effect.fnUntraced(function* <E, R>(
  command: MessageCommand,
  runId: RunId,
  store: Store,
  emitEvent: (event: Omit<OrchestrationV2DomainEvent, "id">) => Effect.Effect<unknown, E, R>,
) {
  if (
    command.createdBy === "user" ||
    command.creationSource !== "mcp" ||
    command.senderThreadId === command.threadId
  )
    return;
  const child = yield* store.getThreadRecords(command.threadId, ["runs"], { runIds: [runId] });
  const taskId = child.runs[0]?.delegatedTaskId;
  const parentThreadId = child.thread.lineage.parentThreadId;
  if (taskId === undefined || parentThreadId === null) return;
  const { subagents } = yield* store.getThreadRecords(parentThreadId, ["subagents"], {
    subagentIds: [taskId],
  });
  const task = subagents[0];
  if (task === undefined || task.runId === null || task.result !== null || !isUserSubChat(task))
    return;
  const owner = (yield* store.getThreadRecords(parentThreadId, ["runs"], { runIds: [task.runId] }))
    .runs[0];
  const now = yield* DateTime.now;
  const scope = { threadId: parentThreadId, runId: task.runId, occurredAt: now };
  if (owner?.delegatedCompletion?.disposition === "stopped") {
    yield* emitEvent({
      ...scope,
      type: "run.updated",
      payload: {
        ...owner,
        delegatedCompletion: {
          ...owner.delegatedCompletion,
          disposition: "open",
          reopenedAfterStop: true,
        },
      },
    });
  }
  yield* emitEvent({
    ...scope,
    type: "subagent.updated",
    nodeId: task.id,
    driver: task.driver,
    providerInstanceId: task.providerInstanceId,
    payload: {
      ...task,
      createdBy: command.createdBy,
      completionDelivery: { state: "pending", observedByRunId: null },
      updatedAt: now,
    },
  });
});

/** A run after the sub's task ended that no task of the parent records. */
const isUnrecordedChat = (
  run: OrchestrationV2Run,
  original: OrchestrationV2Subagent | undefined,
): boolean =>
  run.delegatedTaskId === undefined &&
  original?.completedAt != null &&
  DateTime.toEpochMillis(original.completedAt) <= DateTime.toEpochMillis(run.requestedAt);

// A message the user sent from the parent's composer is on record there.
const SENT_FROM_PARENT = derive
  .delegatedTaskMessage({ commandId: CommandId.make("x") })
  .slice(0, -1);

const typedToSub = (message: OrchestrationV2ConversationMessage): boolean =>
  message.role === "user" &&
  message.createdBy === "user" &&
  message.notification === undefined &&
  message.delegatedCompletion === undefined &&
  message.senderThreadId === undefined &&
  parseCompactCommand(message) === null &&
  !message.id.startsWith(SENT_FROM_PARENT);

interface Exchange {
  readonly threadId: ThreadId;
  readonly name: string;
  readonly runs: Array<OrchestrationV2Run>;
  readonly asked: Array<{ readonly at: DateTime.Utc; readonly text: string }>;
  /** Null while the sub is still at it. */
  readonly endedAt: DateTime.Utc | null;
  readonly answer:
    | { readonly text: string }
    | { readonly lastMessageOf: RunId }
    /** None, or the parent gets it as its task's result. */
    | null;
}

/** The turn a thread is on or about to start, and when the last turn before it started. */
export const readTurnCutoff = Effect.fn("UserSubChats.readTurnCutoff")(function* (
  sql: SqlClient.SqlClient,
  threadId: ThreadId,
) {
  // Queued runs come after the turn that is starting, and a rolled back or failed turn may have
  // left nothing of its context with the agent.
  const rows = yield* sql<{
    readonly runId: RunId;
    readonly status: OrchestrationV2Run["status"];
    readonly startedAt: string | null;
  }>`
    SELECT run_id AS "runId", status, json_extract(payload_json, '$.startedAt') AS "startedAt"
    FROM orchestration_v2_projection_runs
    WHERE thread_id = ${threadId} AND status NOT IN ('queued', 'rolled_back')
    ORDER BY ordinal DESC
    LIMIT 10
  `;
  const current =
    rows.find((run) => ["preparing", "starting", "running"].includes(run.status)) ?? rows[0];
  const since = rows
    .flatMap((run) =>
      run !== current && run.status !== "failed" && run.startedAt !== null ? [run.startedAt] : [],
    )
    .toSorted()
    .at(-1);
  return {
    runId: current?.runId ?? null,
    since: since === undefined ? null : DateTime.makeUnsafe(since),
  };
});

/** What the user and the thread's subs told each other since `since`, oldest first per sub. */
export const readUserSubChats = Effect.fn("UserSubChats.read")(function* (
  sql: SqlClient.SqlClient,
  store: Store,
  parentThreadId: ThreadId,
  since: DateTime.Utc | null,
) {
  const after = since === null ? "" : DateTime.formatIso(since);
  const isNew = (at: DateTime.Utc) => DateTime.formatIso(at) > after;
  const children = yield* sql<{ readonly threadId: ThreadId }>`
    SELECT DISTINCT task.child_thread_id AS "threadId"
    FROM orchestration_v2_projection_subagents AS task
    JOIN orchestration_v2_projection_threads AS child
      ON child.thread_id = task.child_thread_id AND child.deleted_at IS NULL
    WHERE task.thread_id = ${parentThreadId}
      AND task.origin = 'app_owned'
      AND (
        (
          task.completion_delivery_state = 'disposed'
          AND task.run_id IS NOT NULL
          AND task.completed_at > ${after}
          AND json_extract(task.payload_json, '$.createdBy') = 'user'
        )
        OR EXISTS (
          SELECT 1
          FROM orchestration_v2_projection_runs AS run
          JOIN orchestration_v2_projection_messages AS message ON message.run_id = run.run_id
          WHERE run.thread_id = task.child_thread_id
            AND run.status NOT IN ('queued', 'rolled_back')
            AND (run.completed_at IS NULL OR run.completed_at > ${after})
            AND message.role = 'user'
            AND json_extract(message.payload_json, '$.createdBy') = 'user'
        )
      )
  `;
  if (children.length === 0) return [];
  const { subagents } = yield* store.getThreadRecords(parentThreadId, ["subagents"], {
    subagentChildThreadIds: children.map((child) => child.threadId),
  });
  const tasks = new Map(subagents.map((task) => [task.id, task]));
  const exchanges: Array<Exchange> = [];
  for (const { threadId } of children) {
    const { thread, runs, messages } = yield* store.getThreadRecords(
      threadId,
      ["runs", "messages"],
      { messageRoles: ["user"], recentMessageLimit: 60 },
    );
    const original =
      thread.forkedFrom?.type === "node" ? tasks.get(thread.forkedFrom.nodeId) : undefined;
    const title = thread.title.replace(/[\s"[\]<>]+/gu, " ").trim();
    const name = `"${title}" (${thread.modelSelection.model})`;
    const byTask = new Map<NodeId, Exchange>();
    for (const run of runs) {
      if (run.status === "queued" || run.status === "rolled_back" || cancelledBeforeStart(run))
        continue;
      const asked = messages
        .filter((message) => message.runId === run.id && typedToSub(message))
        .map((message) => ({
          // A message that waited in the queue is said when its turn starts.
          at: DateTime.max(message.createdAt, run.startedAt ?? message.createdAt),
          text: designMessageGist(message.text),
        }));
      const task = run.delegatedTaskId === undefined ? undefined : tasks.get(run.delegatedTaskId);
      if (task !== undefined && isUserSubChat(task)) {
        const known = byTask.get(task.id);
        known?.runs.push(run);
        known?.asked.push(...asked);
        if (known !== undefined) continue;
        const exchange = {
          threadId,
          name,
          runs: [run],
          asked,
          endedAt: task.completedAt,
          answer: task.result === null ? null : { text: task.result },
        };
        byTask.set(task.id, exchange);
        exchanges.push(exchange);
      } else if (asked.length > 0) {
        exchanges.push({
          threadId,
          name,
          runs: [run],
          asked,
          endedAt: run.completedAt,
          answer: isUnrecordedChat(run, original) ? { lastMessageOf: run.id } : null,
        });
      }
    }
  }
  // An answer comes with the words it answers, even if an earlier note had those already.
  const isWhole = ({ endedAt, answer }: Exchange) =>
    endedAt !== null && answer !== null && isNew(endedAt);
  const current = exchanges.filter(
    (exchange) => isWhole(exchange) || exchange.asked.some((message) => isNew(message.at)),
  );
  const told = yield* readToldRuns(sql, parentThreadId, current);
  const entries: Array<{
    readonly at: DateTime.Utc;
    readonly speaker: string;
    readonly text: string;
  }> = [];
  for (const exchange of current) {
    const { threadId, name, runs, asked, endedAt, answer } = exchange;
    if (runs.some((run) => told.has(run.id))) continue;
    const whole = isWhole(exchange);
    const speaker = `User to ${name}, thread ${threadId}${endedAt === null ? ", not answered yet" : ""}`;
    for (const { at, text } of asked) if (whole || isNew(at)) entries.push({ at, speaker, text });
    if (!whole || endedAt === null || answer === null) continue;
    const text =
      "text" in answer
        ? answer.text
        : (yield* store.getThreadRecords(threadId, ["messages"], {
            messageRoles: ["assistant"],
            messageRunIds: [answer.lastMessageOf],
          })).messages.findLast((message) => message.text.trim() !== "")?.text;
    if (text !== undefined) entries.push({ at: endedAt, speaker: name, text });
  }
  return entries;
});

/** The runs in which a sub reached the parent's agent itself, by a room post that wakes it or a sent message. */
const readToldRuns = Effect.fn("UserSubChats.readToldRuns")(function* (
  sql: SqlClient.SqlClient,
  parentThreadId: ThreadId,
  exchanges: ReadonlyArray<Exchange>,
) {
  const runs = exchanges.flatMap((exchange) => exchange.runs);
  if (runs.length === 0) return new Set<string>();
  const posted = yield* sql<{ readonly runId: string }>`
    SELECT DISTINCT post.source_run_id AS "runId"
    FROM fork_room_members AS member
    JOIN fork_room_messages AS post ON post.task_group_id = member.task_group_id
    JOIN fork_room_wakes AS wake
      ON wake.task_group_id = post.task_group_id
      AND wake.seq = post.seq
      AND wake.thread_id = member.thread_id
    WHERE member.thread_id = ${parentThreadId}
      AND member.left_at IS NULL
      AND substr(member.task_group_id, 1, 14) = 'thread-family:'
      AND wake.status IN ('reserved', 'delivered')
      AND ${sql.in(
        "post.source_run_id",
        runs.map((run) => run.id),
      )}
  `;
  const told = new Set(posted.map((row) => row.runId));
  const firstStart = runs
    .flatMap((run) => run.startedAt ?? [])
    .map(DateTime.formatIso)
    .toSorted()[0];
  if (firstStart === undefined) return told;
  const sent = yield* sql<{ readonly from: string; readonly at: string }>`
    SELECT json_extract(payload_json, '$.senderThreadId') AS "from", created_at AS "at"
    FROM orchestration_v2_projection_messages
    WHERE thread_id = ${parentThreadId}
      AND role = 'user'
      AND created_at >= ${firstStart}
      AND json_extract(payload_json, '$.senderThreadId') IS NOT NULL
  `;
  for (const run of runs)
    if (
      run.startedAt !== null &&
      sent.some(
        ({ from, at }) =>
          from === run.threadId &&
          at >= DateTime.formatIso(run.startedAt!) &&
          (run.completedAt === null || at <= DateTime.formatIso(run.completedAt)),
      )
    )
      told.add(run.id);
  return told;
});

/** Whether the sub's current turn answers the user, and no agent is woken by it. */
export const isAnsweringUser = Effect.fn("UserSubChats.isAnsweringUser")(function* (
  sql: SqlClient.SqlClient,
  store: Store & Pick<ProjectionStoreV2Shape, "getThreadShell">,
  shell: OrchestrationV2ThreadShell,
) {
  const { parentThreadId, relationshipToParent } = shell.lineage;
  if (relationshipToParent !== "subagent" || parentThreadId === null) return false;
  const { runId } = yield* readTurnCutoff(sql, shell.id);
  if (runId === null) return false;
  const child = yield* store.getThreadRecords(shell.id, ["runs"], { runIds: [runId] });
  const run = child.runs[0];
  const taskId =
    run?.delegatedTaskId ??
    (child.thread.forkedFrom?.type === "node" ? child.thread.forkedFrom.nodeId : undefined);
  if (run === undefined || taskId === undefined) return false;
  const { subagents } = yield* store.getThreadRecords(parentThreadId, ["subagents"], {
    subagentIds: [taskId],
  });
  const task = subagents[0];
  if (task === undefined || !(isUserSubChat(task) || isUnrecordedChat(run, task))) return false;
  // `@main` names the top thread, which a sub of a sub was not started by.
  const parent = yield* store.getThreadShell(parentThreadId);
  return parent !== null && isListedThreadLineage(parent.lineage);
});
