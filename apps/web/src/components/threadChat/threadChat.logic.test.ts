import { MessageId, NodeId, RunId, ThreadId, TurnItemId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2ProjectedTurnItem } from "@t3tools/contracts/orchestrationV2";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vite-plus/test";

import { makeThreadProjectionFixture } from "~/test-fixtures";
import type { MessagesTimelineRow } from "../chat/MessagesTimeline.logic";
import { deriveMemberStatus } from "./memberStatus";
import {
  deriveChatReplies,
  deriveThreadMembers,
  filterChatRows,
  HOST_MEMBER,
  messageRecipients,
  nextMemberFilter,
  quotedTaskId,
  runTaskId,
  unseenAnswerCounts,
} from "./threadChat.logic";

const at = (minute: number) => DateTime.makeUnsafe(Date.UTC(2026, 11, 22, 10, minute));
const parent = ThreadId.make("parent");
const host = { instanceId: ProviderInstanceId.make("claude"), model: "opus" };
const neon = { instanceId: ProviderInstanceId.make("agy"), model: "neon" };
const sol = { instanceId: ProviderInstanceId.make("codex"), model: "sol" };

type Child = Parameters<typeof deriveThreadMembers>[1][number];
type Task = Parameters<typeof deriveThreadMembers>[2][number];

const child = (
  id: string,
  modelSelection: Child["modelSelection"],
  minute: number,
  overrides: Partial<Child> = {},
): Child => ({
  id: ThreadId.make(id),
  createdBy: "user",
  creationSource: "web",
  createdAt: at(minute),
  lineage: { rootThreadId: parent, parentThreadId: parent, relationshipToParent: "subagent" },
  modelSelection,
  archivedAt: null,
  deletedAt: null,
  ...overrides,
});
const task = (childId: string, model: typeof neon, overrides: Partial<Task> = {}): Task => ({
  runId: null,
  origin: "app_owned",
  createdBy: "user",
  childThreadId: ThreadId.make(childId),
  modelSelection: model,
  providerInstanceId: model.instanceId,
  model: model.model,
  startedAt: at(0),
  ...overrides,
});
const thread = { id: parent, modelSelection: host };
const members = deriveThreadMembers(
  thread,
  [child("neon-1", neon, 1), child("sol-1", sol, 2), child("neon-2", neon, 3)],
  [],
)!;

describe("deriveThreadMembers", () => {
  it("groups the user's threads by model and continues the latest open one", () => {
    expect(members.list.map(({ key, currentThreadId }) => [key, currentThreadId])).toEqual([
      [HOST_MEMBER, null],
      ["agy/neon", "neon-2"],
      ["codex/sol", "sol-1"],
    ]);
    const archived = deriveThreadMembers(
      thread,
      [child("neon-1", neon, 1), child("neon-2", neon, 3, { archivedAt: at(4) })],
      [],
    )!;
    expect(archived.list[1]).toMatchObject({
      threadIds: ["neon-1", "neon-2"],
      currentThreadId: "neon-1",
    });
  });

  it("leaves out agents the thread's own agent started, forks, and deleted threads", () => {
    expect(
      deriveThreadMembers(
        thread,
        [
          child("by-agent", neon, 1, { createdBy: "agent" }),
          child("native", neon, 1, { creationSource: "provider" }),
          child("fork", neon, 1, {
            lineage: { rootThreadId: parent, parentThreadId: parent, relationshipToParent: "fork" },
          }),
          child("deleted", neon, 1, { deletedAt: at(2) }),
        ],
        [task("by-agent", neon, { createdBy: "agent" })],
      ),
    ).toBeNull();
  });

  it("knows a member from its card until its thread's shell loads", () => {
    expect(deriveThreadMembers(thread, [], [task("neon-1", neon)])?.list[1]).toMatchObject({
      key: "agy/neon",
      currentThreadId: "neon-1",
    });
  });

  it("keeps the screens of a design apart although one model makes them all", () => {
    const screens = new Map([
      [ThreadId.make("sign-in"), "Sign in"],
      [ThreadId.make("list"), "List"],
    ]);
    const makers = deriveThreadMembers(
      thread,
      [child("sign-in", host, 1, { createdBy: "agent" }), child("neon-1", neon, 1)],
      [task("sign-in", host), task("list", host)],
      screens,
    )!;
    expect(makers.list.map(({ screen, currentThreadId }) => [screen, currentThreadId])).toEqual([
      [undefined, null],
      ["Sign in", "sign-in"],
      ["List", "list"],
      [undefined, "neon-1"],
    ]);
    expect(new Set(makers.list.map(({ key }) => key)).size).toBe(4);
  });
});

const row = {
  user: (id: string, text: string) =>
    ({
      kind: "message",
      id,
      message: { id, role: "user", text, runId: null },
    }) as unknown as MessagesTimelineRow,
  assistant: (id: string) =>
    ({
      kind: "message",
      id,
      message: { id, role: "assistant", text: id, runId: "run" },
    }) as unknown as MessagesTimelineRow,
  answer: (id: string, childId: string, runId: string | null = null) =>
    ({
      kind: "event",
      id,
      projectedItem: {
        item: { type: "subagent", origin: "app_owned", runId, childThreadId: childId },
      },
    }) as unknown as MessagesTimelineRow,
};
const rows = [
  row.user("ask-all", "model:agy/neon model:claude/opus compare"),
  row.assistant("host-1"),
  { kind: "context-compaction", id: "compacted" } as MessagesTimelineRow,
  row.assistant("host-2"),
  row.answer("neon-answer", "neon-1"),
  row.answer("neon-again", "neon-2"),
  row.answer("dispatched", "sub-of-host", "run"),
  row.user("ask-sol", "model:codex/sol why"),
  row.answer("sol-answer", "sol-1"),
  row.user("ask-host", "thanks, model:agy/neon was right"),
];

describe("chat rows", () => {
  it("gives each speaker its replies and keeps an agent's own subagents in its reply", () => {
    const shapes = [...deriveChatReplies(rows, members)].map(
      ([id, { speaker, start, end }]) =>
        [id, speaker, [start && "start", end && "end"].filter(Boolean).join(" ")] as const,
    );
    expect(shapes).toEqual([
      ["host-1", HOST_MEMBER, "start"],
      ["compacted", HOST_MEMBER, ""],
      ["host-2", HOST_MEMBER, "end"],
      ["neon-answer", "agy/neon", "start end"],
      ["neon-again", "agy/neon", "start end"],
      ["dispatched", HOST_MEMBER, "start end"],
      ["sol-answer", "codex/sol", "start end"],
    ]);
  });

  it("names a reply after the run it shows, also where its first row belongs to none", () => {
    const working = { kind: "working", id: "working" } as unknown as MessagesTimelineRow;
    const thinking = { kind: "thinking", id: "thinking" } as unknown as MessagesTimelineRow;
    const replies = deriveChatReplies(
      [row.user("ask", "hi"), working, row.assistant("reply"), thinking, row.user("next", "ok")],
      { list: [], keyByThread: new Map() },
    );
    expect([...replies].map(([id, { runId }]) => [id, runId])).toEqual([
      ["working", "run"],
      ["reply", null],
      ["thinking", null],
    ]);
  });

  it("filters to what a member said and was told", () => {
    const shown = (...keys: string[]) =>
      filterChatRows(rows, members, new Set(keys)).map(({ id }) => id);
    expect(shown("agy/neon")).toEqual(["ask-all", "neon-answer", "neon-again"]);
    expect(shown("codex/sol")).toEqual(["ask-sol", "sol-answer"]);
    expect(shown(HOST_MEMBER)).toEqual([
      "ask-all",
      "host-1",
      "compacted",
      "host-2",
      "dispatched",
      "ask-host",
    ]);
  });

  it("reads a message to a model that never joined as one for the thread's own agent", () => {
    expect(messageRecipients({ text: "model:kiro/other hi" }, members)).toEqual([HOST_MEMBER]);
  });
});

describe("member filter", () => {
  const answers = (neonAt: number[]) => new Map([["agy/neon", neonAt]]);

  it("counts a hidden member's answers from when it was hidden", () => {
    const first = nextMemberFilter(null, [HOST_MEMBER], members, answers([1, 2]))!;
    expect(unseenAnswerCounts(first, members, answers([1, 2])).size).toBe(0);
    // Showing one more member does not mark what is still hidden as seen.
    const second = nextMemberFilter(
      first,
      [HOST_MEMBER, "codex/sol"],
      members,
      answers([1, 2, 3]),
    )!;
    expect(unseenAnswerCounts(second, members, answers([1, 2, 3]))).toEqual(
      new Map([["agy/neon", 1]]),
    );
  });

  it("shows everyone again rather than an empty or complete list", () => {
    const all = members.list.map(({ key }) => key);
    expect(nextMemberFilter(null, [], members, answers([]))).toBeNull();
    expect(nextMemberFilter(null, all, members, answers([]))).toBeNull();
    expect(nextMemberFilter(null, ["kiro/gone"], members, answers([]))).toBeNull();
    // A model written to for the first time stays shown until it joins.
    expect(nextMemberFilter(null, ["agy/neon", "kiro/new"], members, answers([]))?.shown).toEqual([
      "agy/neon",
      "kiro/new",
    ]);
  });
});

/** Neon's thread: the turn it was started for, then a follow-up. */
function memberThread() {
  const base = makeThreadProjectionFixture();
  const run = (id: string, delegatedTaskId?: string) =>
    ({
      id: RunId.make(id),
      status: "completed",
      completedAt: at(5),
      ...(delegatedTaskId && { delegatedTaskId: NodeId.make(delegatedTaskId) }),
    }) as unknown as (typeof base)["runs"][number];
  const said = (id: string, runId: string) =>
    ({
      item: {
        id: TurnItemId.make(id),
        type: "assistant_message",
        messageId: MessageId.make(id),
        runId: RunId.make(runId),
        text: "Looks good to me",
      },
    }) as unknown as OrchestrationV2ProjectedTurnItem;
  return {
    ...base,
    thread: {
      ...base.thread,
      id: ThreadId.make("neon-1"),
      forkedFrom: { type: "node" as const, threadId: parent, nodeId: NodeId.make("task-1") },
    },
    runs: [run("run-1"), run("run-2", "task-2")],
    visibleTurnItems: [said("answer-1", "run-1"), said("answer-2", "run-2")],
  };
}

describe("a member's turns and their cards", () => {
  const own = (id: string, result = "Looks good to me") => ({
    id: NodeId.make(id),
    childThreadId: ThreadId.make("neon-1"),
    result,
  });

  it("matches the first turn by the card its thread was forked from", () => {
    const { thread, runs } = memberThread();
    expect(runs.map((run) => runTaskId(thread, run))).toEqual(["task-1", "task-2"]);
  });

  it("finds a quoted answer by its message, not by a later one that reads the same", () => {
    const quote = {
      threadId: ThreadId.make("neon-1"),
      messageId: MessageId.make("answer-1"),
      text: "Looks good to me",
    };
    const cards = [own("task-1"), own("task-2")];
    expect(quotedTaskId(cards, quote, memberThread())).toBe("task-1");
    // Without the member's thread, the text is all there is to go by.
    const worded = [own("task-1", "**Looks** good to me."), own("task-2", "No, it leaks")];
    expect(quotedTaskId(worded, quote, undefined)).toBe("task-1");
  });
});

describe("deriveMemberStatus", () => {
  const working = (turns: Record<string, boolean>) => {
    const base = memberThread();
    const providerThreadId = "provider-thread";
    const run = {
      ...base.runs[0]!,
      status: "running" as const,
      completedAt: null,
      providerThreadId,
    };
    return {
      ...base,
      thread: { ...base.thread, activeProviderThreadId: providerThreadId },
      runs: [run],
      providerThreads: [{ id: providerThreadId, providerSessionId: "session" }],
      providerSessions: [
        {
          id: "session",
          driver: ProviderDriverKind.make("codex"),
          providerInstanceId: neon.instanceId,
          capabilities: { turns },
        },
      ],
    } as unknown as Parameters<typeof deriveMemberStatus>[0];
  };

  it("says a message joins the work only where the server delivers it so", () => {
    const steerable = (turns: Record<string, boolean>) =>
      deriveMemberStatus(working(turns)).steerable;
    expect(steerable({ supportsActiveSteering: true })).toBe(true);
    expect(steerable({ supportsActiveSteering: true, activeSteeringInterruptsTools: true })).toBe(
      false,
    );
    expect(steerable({ supportsActiveSteering: false })).toBe(false);
  });
});
