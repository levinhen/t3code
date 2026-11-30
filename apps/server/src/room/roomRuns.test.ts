import { describe, expect, it } from "@effect/vitest";
import * as DateTime from "effect/DateTime";
import {
  MessageId,
  ProjectId,
  ProviderInstanceId,
  ProviderThreadId,
  RoomDeliveryId,
  RunId,
  TaskGroupId,
  ThreadId,
} from "@t3tools/contracts";

import { isMemberIdle, needsReprime, roomRunOwner, writerBlocking } from "./roomRuns.ts";
import { checkoutKeyOf } from "./roomRuns.ts";

const thread = ThreadId.make("thread-a");
const delivery = (id: string, roomId: string) => ({
  id: RoomDeliveryId.make(id),
  roomId: TaskGroupId.make(roomId),
  threadId: thread,
  generation: 1,
  messageId: MessageId.make(`message:room:${id}`),
});
const run = (id: string, userMessageId: string, fields: object = {}) => ({
  id: RunId.make(id),
  userMessageId: MessageId.make(userMessageId),
  ...fields,
});

describe("roomRunOwner", () => {
  const runs = [
    run("r1", "message:room:d1"),
    run("r2", "continue-r1", { restartContinuationOfRunId: RunId.make("r1") }),
    run("r3", "continue-r2", { usageLimitContinuationOfRunId: RunId.make("r2") }),
    run("r4", "user-typed"),
    run("r5", "manual", { manualContinuationOfRunId: RunId.make("r1") }),
    run("r6", "message:room:d2"),
  ];
  const deliveries = [delivery("d1", "room-a"), delivery("d2", "room-b")];

  it("follows automatic continuations back to the delivery that started them", () => {
    expect(roomRunOwner(runs, deliveries, RunId.make("r3"))).toEqual({
      roomId: "room-a",
      threadId: thread,
      generation: 1,
      deliveryId: "d1",
    });
  });

  it("keeps a run with the room that sent it after the member moves rooms", () => {
    expect(roomRunOwner(runs, deliveries, RunId.make("r6"))?.roomId).toBe("room-b");
  });

  it("gives private turns and manual continuations no room", () => {
    expect(roomRunOwner(runs, deliveries, RunId.make("r4"))).toBeNull();
    expect(roomRunOwner(runs, deliveries, RunId.make("r5"))).toBeNull();
  });
});

describe("isMemberIdle", () => {
  it.each([
    [{ activeRunId: null, status: "completed", pendingRuntimeRequest: null }, true],
    [{ activeRunId: null, status: "idle", pendingRuntimeRequest: null }, true],
    [{ activeRunId: RunId.make("r"), status: "running", pendingRuntimeRequest: null }, false],
    [{ activeRunId: null, status: "queued", pendingRuntimeRequest: null }, false],
  ] as const)("%o is idle: %s", (shell, idle) => {
    expect(isMemberIdle(shell)).toBe(idle);
  });
});

describe("writerBlocking", () => {
  const project = ProjectId.make("project");
  const member = (handle: string, fields: object) => ({
    threadId: ThreadId.make(handle),
    handle,
    checkoutKey: checkoutKeyOf({ projectId: project, worktreePath: null }),
    writer: true,
    busy: false,
    ...fields,
  });

  it("makes a writer wait for another busy writer in the same checkout", () => {
    const target = member("codex", {});
    const members = [target, member("claude", { busy: true })];
    expect(writerBlocking(target, members)?.handle).toBe("claude");
  });

  it("lets readers and writers in their own worktree start", () => {
    const busyWriter = member("claude", { busy: true });
    expect(writerBlocking(member("gemini", { writer: false }), [busyWriter])).toBeNull();
    expect(
      writerBlocking(member("codex", { checkoutKey: "/worktrees/x" }), [busyWriter]),
    ).toBeNull();
  });
});

describe("needsReprime", () => {
  const instance = ProviderInstanceId.make("codex");
  const contextRun = (id: string, ordinal: number, fields: object = {}) => ({
    id: RunId.make(id),
    ordinal,
    status: "completed" as const,
    startedAt: null as never,
    freshContext: undefined,
    providerThreadId: ProviderThreadId.make("pt-1"),
    providerInstanceId: instance,
    ...fields,
  });
  const started = { startedAt: DateTime.makeUnsafe("2026-11-30T00:00:00.000Z") };

  it.each([
    ["the member had no delivery yet", null, [], false, true],
    [
      "nothing changed",
      "r1",
      [contextRun("r1", 1, started), contextRun("r2", 2, started)],
      false,
      false,
    ],
    ["the conversation was compacted", "r1", [contextRun("r1", 1, started)], true, true],
    [
      "a fresh-context run started",
      "r1",
      [contextRun("r1", 1, started), contextRun("r2", 2, { ...started, freshContext: true })],
      false,
      true,
    ],
    [
      "the provider session changed",
      "r1",
      [
        contextRun("r1", 1, started),
        contextRun("r2", 2, { ...started, providerThreadId: ProviderThreadId.make("pt-2") }),
      ],
      false,
      true,
    ],
    ["the anchor run is out of reach", "r0", [contextRun("r1", 1, started)], false, true],
  ] as const)("when %s: %s", (_name, anchor, runs, compacted, expected) => {
    expect(
      needsReprime({
        anchorRunId: anchor === null ? null : RunId.make(anchor),
        runs: runs as never,
        compactedSinceAnchor: compacted,
      }),
    ).toBe(expected);
  });
});
