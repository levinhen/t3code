import { expect, it } from "@effect/vitest";
import { EnvironmentId, TaskGroupId, type ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";

import * as ThreadManagement from "../../../orchestration-v2/ThreadManagementService.ts";
import * as SqlitePersistence from "../../../persistence/Sqlite.ts";
import * as RoomService from "../../../room/RoomService.ts";
import * as RoomStore from "../../../room/RoomStore.ts";
import { makeFakeRoomThreads } from "../../../room/RoomThreads.testkit.ts";
import * as ServerSettings from "../../../serverSettings.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { liveThreadShell } from "../../McpToolAccess.testkit.ts";
import * as RoomHandlers from "./handlers.ts";
import { RoomToolkit } from "./tools.ts";

const room = TaskGroupId.make("room");

const scopeFor = (threadId: ThreadId) =>
  Layer.succeed(McpInvocationContext.McpInvocationContext, {
    environmentId: EnvironmentId.make("environment:room"),
    requestNamespace: `provider:${threadId}`,
    thread: {
      threadId,
      providerSessionId: `provider:${threadId}`,
      providerInstanceId: ProviderInstanceId.make("codex"),
    },
    client: undefined,
    capabilities: new Set(["orchestration" as const]),
    issuedAt: 0,
    room: true,
  });

it.effect("posts as the calling member and reads what it may see", () => {
  const fake = makeFakeRoomThreads();
  fake.addGroup(room, "Auth refactor");
  const dev = fake.addThread("thread-dev", { taskGroupId: room });
  const reviewer = fake.addThread("thread-reviewer", {
    taskGroupId: room,
    model: "claude-opus-5-5",
    worktreePath: "/w/reviewer",
  });
  const outsider = fake.addThread("thread-outsider");
  const layerRooms = RoomService.layer.pipe(
    Layer.provideMerge(RoomStore.layer),
    Layer.provideMerge(fake.layer),
    Layer.provide(ServerSettings.ServerSettingsService.layerTest({ roomsEnabled: true })),
    Layer.provide(SqlitePersistence.layerMemory),
  );
  const asCaller = (threadId: ThreadId) =>
    McpToolAccess.HandlersLayer.layer(RoomHandlers.layer).pipe(
      Layer.provideMerge(scopeFor(threadId)),
      Layer.provideMerge(
        Layer.mock(ThreadManagement.ThreadManagementService)({
          getThreadShell: (id) => Effect.succeed(liveThreadShell(id)),
        }),
      ),
    );
  const call = <Name extends keyof typeof RoomToolkit.tools>(
    threadId: ThreadId,
    name: Name,
    params: Parameters<Effect.Success<typeof RoomToolkit>["handle"]>[1],
  ) =>
    Effect.gen(function* () {
      const toolkit = yield* RoomToolkit;
      return yield* toolkit.handle(name, params as never).pipe(
        Stream.unwrap,
        Stream.runCollect,
        Effect.map((parts) => parts.at(-1)?.result),
      );
    }).pipe(Effect.provide(asCaller(threadId)));

  return Effect.gen(function* () {
    const rooms = yield* RoomService.RoomService;
    yield* rooms.open({ roomId: room });
    const posted = yield* call(dev, "room_post", {
      text: "@claude Please review src/session/expiry.ts on feat/session.",
      kind: "request",
      clientRequestId: "ask-1",
    });
    expect(posted).toMatchObject({
      woken: [{ handle: "claude", outcome: "queued" }],
      message: expect.stringContaining("@claude gets it now"),
    });
    const again = yield* call(dev, "room_post", {
      text: "@claude Please review src/session/expiry.ts on feat/session.",
      kind: "request",
      clientRequestId: "ask-1",
    });
    expect(again).toMatchObject({ seq: (posted as { seq: number }).seq });

    const read = yield* call(reviewer, "room_read", {});
    expect(read).toMatchObject({
      scope: "room",
      canSetNotice: true,
      you: "@claude",
      // It joined after @codex, so it reads from its own arrival on.
      messages: [
        expect.stringContaining("@codex [request → @claude]: @claude Please review"),
        "#2 system: @claude joined the room.",
      ],
    });

    const child = fake.addThread("thread-sub");
    fake.setShell(child, {
      lineage: { rootThreadId: dev, parentThreadId: dev, relationshipToParent: "subagent" },
    });
    expect(yield* call(dev, "room_read", { scope: "family" })).toMatchObject({
      scope: "family",
      canSetNotice: false,
    });
    expect(yield* call(child, "room_read", {})).toMatchObject({
      scope: "family",
      canSetNotice: false,
    });
    expect(
      yield* call(child, "room_set_notice", { text: "denied", expectedRevision: 0 }),
    ).toMatchObject({
      code: "capability_denied",
    });

    // Only the handles the text starts with wake anyone.
    expect(
      yield* call(dev, "room_post", {
        text: "Merged the fix @claude suggested on feat/session.",
        kind: "notify",
      }),
    ).toMatchObject({ woken: [], message: expect.stringContaining("It wakes no one.") });

    // A query matches every word in any case, newest first, and pages back with beforeSeq.
    const found = yield* call(dev, "room_read", { query: "FEAT/SESSION  merged", limit: 5 });
    expect(found).toMatchObject({
      messages: [expect.stringContaining("Merged the fix @claude suggested")],
      earlierBeforeSeq: null,
    });
    const newest = yield* call(dev, "room_read", { query: "feat/session", limit: 1 });
    expect(newest).toMatchObject({ messages: [expect.stringContaining("Merged the fix")] });
    const older = yield* call(dev, "room_read", {
      query: "feat/session",
      beforeSeq: (newest as { earlierBeforeSeq: number }).earlierBeforeSeq,
    });
    expect(older).toMatchObject({
      messages: [expect.stringContaining("@claude Please review")],
      earlierBeforeSeq: null,
    });
    // A member searches only what it may read: @claude joined after @codex did.
    expect(yield* call(dev, "room_read", { query: "joined" })).toMatchObject({
      messages: [
        expect.stringContaining("@claude joined"),
        expect.stringContaining("@codex joined"),
      ],
    });
    expect(yield* call(reviewer, "room_read", { query: "joined" })).toMatchObject({
      messages: ["#2 system: @claude joined the room."],
    });

    expect(
      yield* call(reviewer, "room_set_notice", {
        text: "@codex writes feat/session; @claude reviews.",
        expectedRevision: 0,
      }),
    ).toMatchObject({ revision: 1 });
    expect(yield* call(dev, "room_read", { limit: 1 })).toMatchObject({
      notice: { text: "@codex writes feat/session; @claude reviews.", revision: 1 },
      messages: [expect.stringContaining("system: @claude updated the room notice.")],
    });
    expect(
      yield* call(dev, "room_set_notice", { text: "Something else.", expectedRevision: 0 }),
    ).toMatchObject({
      code: "invalid_request",
      message: expect.stringContaining("it is at revision 1 now"),
    });

    expect(yield* call(dev, "room_post", { text: "x", kind: "request" })).toMatchObject({
      code: "invalid_request",
      message:
        "A request asks someone: start its text with the @handles of the members it asks, or answer a request with replyTo.",
    });
    expect(yield* call(outsider, "room_post", { text: "hello", kind: "notify" })).toMatchObject({
      code: "capability_denied",
    });
  }).pipe(Effect.provide(layerRooms));
});
