import { assert, it } from "@effect/vitest";
import { TaskGroupId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";

import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as RoomService from "./RoomService.ts";
import * as RoomStore from "./RoomStore.ts";
import * as RoomThreads from "./RoomThreads.ts";
import { makeFakeRoomThreads } from "./RoomThreads.testkit.ts";

const layerRooms = (roomsEnabled: boolean) =>
  RoomService.layer.pipe(
    Layer.provideMerge(RoomStore.layer),
    // An empty group: opening it adds no members.
    Layer.provide(
      Layer.mock(RoomThreads.RoomThreads)({
        getGroup: () => Effect.succeed({ title: "New task group", archivedAt: null }),
        listGroupThreadIds: () => Effect.succeed([]),
        touchGroup: () => Effect.void,
        signals: Stream.never,
      }),
    ),
    Layer.provide(ServerSettings.layerTest({ roomsEnabled })),
    Layer.provideMerge(SqlitePersistence.layerMemory),
  );

it.effect(
  "a new task group starts with room chat on, and a room the user closed stays closed",
  () =>
    Effect.gen(function* () {
      const rooms = yield* RoomService.RoomService;
      const store = yield* RoomStore.RoomStore;
      const group = TaskGroupId.make("group:new");

      yield* rooms.openForNewGroup(group);
      assert.strictEqual((yield* store.getState(group))?.status, "open");

      yield* rooms.close({ roomId: group });
      yield* rooms.openForNewGroup(group);
      assert.strictEqual((yield* store.getState(group))?.status, "closed");
    }).pipe(Effect.provide(layerRooms(true))),
);

it.effect("a new task group gets no room while Rooms is off", () =>
  Effect.gen(function* () {
    const rooms = yield* RoomService.RoomService;
    const store = yield* RoomStore.RoomStore;
    const group = TaskGroupId.make("group:new");

    yield* rooms.openForNewGroup(group);
    assert.isNull(yield* store.getState(group));
  }).pipe(Effect.provide(layerRooms(false))),
);

it.effect(
  "admits a newly grouped thread to checkMember and setNoticeAsMember before signals fire",
  () => {
    const fake = makeFakeRoomThreads();
    const group = TaskGroupId.make("group:eager");
    fake.addGroup(group, "Eager join");
    const layer = RoomService.layer.pipe(
      Layer.provideMerge(RoomStore.layer),
      Layer.provideMerge(fake.layer),
      Layer.provide(ServerSettings.layerTest({ roomsEnabled: true })),
      Layer.provideMerge(SqlitePersistence.layerMemory),
    );
    return Effect.gen(function* () {
      const rooms = yield* RoomService.RoomService;
      yield* rooms.openForNewGroup(group);

      // Add a thread without emitting a membership signal yet, as right after thread.created commits.
      const thread = fake.addThread("thread-new", { taskGroupId: group });
      assert.isFalse(rooms.isMember(thread));
      assert.isTrue(yield* rooms.checkMember!(thread));
      assert.isTrue(rooms.isMember(thread));

      const thread2 = fake.addThread("thread-second", { taskGroupId: group });
      const notice = yield* rooms.setNoticeAsMember({
        threadId: thread2,
        text: "Key entry: src/webhooks/worker.ts",
        expectedRevision: 0,
      });
      assert.strictEqual(notice.revision, 1);
    }).pipe(Effect.provide(layer));
  },
);
