import { MessageId, NodeId, RunId, ThreadId, TurnItemId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2TurnItem } from "@t3tools/contracts/orchestrationV2";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vite-plus/test";

import { deriveTimelineEntriesFromVisibleTurnItems } from "../../session-logic";
import { deriveMessagesTimelineRows } from "../chat/MessagesTimeline.logic";
import { keepTurnsWhole } from "./keepTurnsWhole";

const threadId = ThreadId.make("thread");
const run = RunId.make("run");
let clock = 0;
const base = (id: string, runId: RunId | null) => {
  clock += 1;
  const at = DateTime.makeUnsafe(Date.UTC(2026, 11, 22, 10, 0, clock));
  return {
    id: TurnItemId.make(id),
    threadId,
    runId,
    nodeId: null,
    providerThreadId: null,
    providerTurnId: null,
    nativeItemRef: null,
    parentItemId: null,
    ordinal: clock,
    status: "completed" as OrchestrationV2TurnItem["status"],
    title: null,
    startedAt: at,
    completedAt: at,
    updatedAt: at,
  };
};
const user = (
  id: string,
  runId: RunId | null,
  extra: Partial<Extract<OrchestrationV2TurnItem, { type: "user_message" }>> = {},
): OrchestrationV2TurnItem => ({
  ...base(id, runId),
  type: "user_message",
  messageId: MessageId.make(id),
  createdBy: "user",
  creationSource: "web",
  inputIntent: "turn_start",
  text: id,
  attachments: [],
  ...extra,
});
const aside = (id: string) => user(id, null, { directSubthreads: true });
const answer = (id: string): OrchestrationV2TurnItem => ({
  ...base(id, null),
  type: "subagent",
  subagentId: NodeId.make(id),
  origin: "app_owned",
  driver: ProviderDriverKind.make("antigravity"),
  providerInstanceId: ProviderInstanceId.make("agy"),
  childThreadId: ThreadId.make("neon"),
  prompt: id,
  result: null,
});
const tool = (id: string, status: OrchestrationV2TurnItem["status"] = "completed") =>
  ({
    ...base(id, run),
    status,
    type: "command_execution",
    input: id,
    output: "",
    exitCode: 0,
  }) satisfies OrchestrationV2TurnItem;
const reply = (id: string, runId: RunId = run): OrchestrationV2TurnItem => ({
  ...base(id, runId),
  type: "assistant_message",
  messageId: MessageId.make(id),
  text: id,
  streaming: false,
});
const entriesOf = (items: ReadonlyArray<OrchestrationV2TurnItem>) =>
  deriveTimelineEntriesFromVisibleTurnItems({
    visibleTurnItems: items.map((item, position) => ({
      position,
      visibility: "local" as const,
      sourceThreadId: threadId,
      sourceItemId: item.id,
      item,
    })),
    optimisticMessages: [],
  });
const orderOf = (...items: OrchestrationV2TurnItem[]) =>
  keepTurnsWhole(entriesOf(items)).map(({ id }) => id);

describe("keepTurnsWhole", () => {
  it("puts what was said to another model below the turn it interrupted", () => {
    expect(
      orderOf(user("ask", run), tool("before"), aside("neon"), answer("card"), tool("after")),
    ).toEqual(["ask", "before", "after", "neon", "card"]);
  });

  it("ends the turn at the user's next message to the agent, a steer included", () => {
    expect(
      orderOf(
        user("ask", run),
        aside("neon"),
        answer("card"),
        tool("work"),
        user("steer", run, { inputIntent: "steer" }),
        reply("done"),
        aside("neon-2"),
        answer("card-2"),
        user("next", RunId.make("run-2")),
        reply("next-done", RunId.make("run-2")),
      ),
    ).toEqual([
      "ask",
      "work",
      "neon",
      "card",
      "steer",
      "done",
      "neon-2",
      "card-2",
      "next",
      "next-done",
    ]);
  });

  it("returns the same array while nothing has to move", () => {
    const entries = entriesOf([user("ask", run), reply("done"), aside("neon"), answer("card")]);
    expect(keepTurnsWhole(entries)).toBe(entries);
    const cut = entriesOf([user("ask", run), aside("neon"), reply("done")]);
    expect(keepTurnsWhole(cut)).toBe(keepTurnsWhole(cut));
  });

  it("keeps the running turn's live rows above the message to another model", () => {
    const items = [
      user("ask", run),
      tool("before"),
      aside("neon"),
      answer("card"),
      tool("after", "running"),
    ];
    const rowsWhile = (isWorking: boolean) =>
      deriveMessagesTimelineRows({
        timelineEntries: keepTurnsWhole(entriesOf(items)),
        latestRun: {
          runId: run,
          status: isWorking ? "running" : "completed",
          startedAt: DateTime.formatIso(items[0]!.startedAt!),
          completedAt: isWorking ? null : DateTime.formatIso(items.at(-1)!.completedAt!),
        },
        runningRunId: isWorking ? run : null,
        isWorking,
        turnDiffSummaries: [],
        supportsConversationRollback: false,
      });
    const running = rowsWhile(true).map(({ kind, id }) => (kind === "message" ? id : kind));
    expect(running.slice(0, 2)).toEqual(["ask", "working"]);
    expect(running.slice(-2)).toEqual(["neon", "event"]);
    expect(running).toContain("work-live");
    expect(running).toHaveLength(5);
    expect(
      rowsWhile(false)
        .map(({ id }) => id)
        .slice(-2),
    ).toEqual(["neon", "card"]);
  });
});
