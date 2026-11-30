import { expect, it } from "@effect/vitest";
import { EnvironmentId, ProviderInstanceId, TaskGroupId, type ThreadId } from "@t3tools/contracts";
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
      text: "Please review src/session/expiry.ts on feat/session.",
      kind: "request",
      mentions: ["claude"],
      clientRequestId: "ask-1",
    });
    expect(posted).toMatchObject({
      woken: [{ handle: "claude", outcome: "queued" }],
      message: expect.stringContaining("@claude gets it now"),
    });
    const again = yield* call(dev, "room_post", {
      text: "Please review src/session/expiry.ts on feat/session.",
      kind: "request",
      mentions: ["claude"],
      clientRequestId: "ask-1",
    });
    expect(again).toMatchObject({ seq: (posted as { seq: number }).seq });

    const read = yield* call(reviewer, "room_read", {});
    expect(read).toMatchObject({
      you: "@claude",
      // It joined after @codex, so it reads from its own arrival on.
      messages: [
        expect.stringContaining("@codex [request → @claude]: Please review"),
        "#2 system: @claude joined the room.",
      ],
    });

    expect(yield* call(dev, "room_post", { text: "x", kind: "request" })).toMatchObject({
      code: "invalid_request",
      message: "A request needs mentions or replyTo, so someone is asked to answer it.",
    });
    expect(yield* call(outsider, "room_post", { text: "hello", kind: "notify" })).toMatchObject({
      code: "capability_denied",
    });
  }).pipe(Effect.provide(layerRooms));
});
