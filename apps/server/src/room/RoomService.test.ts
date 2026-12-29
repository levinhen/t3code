import { assert, it } from "@effect/vitest";
import { ProjectId, TaskGroupId, type ThreadId } from "@t3tools/contracts/baseSchemas";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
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

const layerWithThreads = (fake: ReturnType<typeof makeFakeRoomThreads>) =>
  RoomService.layer.pipe(
    Layer.provideMerge(RoomStore.layer),
    Layer.provideMerge(fake.layer),
    Layer.provide(ServerSettings.layerTest({ roomsEnabled: true })),
    Layer.provideMerge(SqlitePersistence.layerMemory),
  );

const AT = DateTime.makeUnsafe("2026-12-22T00:00:00.000Z");
/** Every MCP request makes these checks, so none may read a shell or walk a whole group. */
const ONE_ROW = { shells: 0, rows: 1, taskLists: 0, groupLists: 0 };

it.effect("checkMember follows each change to a thread at once, from its own row", () => {
  const fake = makeFakeRoomThreads();
  const [first, second, closed] = ["first", "second", "closed"].map((id) =>
    TaskGroupId.make(`group:${id}`),
  ) as [TaskGroupId, TaskGroupId, TaskGroupId];
  for (const group of [first, second, closed]) fake.addGroup(group, group);
  return Effect.gen(function* () {
    const rooms = yield* RoomService.RoomService;
    const check = (threadId: ThreadId) => fake.countReads(rooms.checkMember!(threadId));
    for (const group of [first, second, closed]) yield* rooms.openForNewGroup(group);
    yield* rooms.close({ roomId: closed });

    // These threads never signal: the check alone has to see each change.
    const thread = fake.addThread("thread");
    assert.deepStrictEqual(yield* check(thread), { value: false, reads: ONE_ROW });
    fake.setShell(thread, { taskGroupId: first });
    assert.isTrue((yield* check(thread)).value);
    assert.deepStrictEqual(yield* check(thread), { value: true, reads: ONE_ROW });

    for (const [left, back] of [
      [{ archivedAt: AT }, { archivedAt: null }],
      [{ taskGroupId: null }, { taskGroupId: first }],
      [{ taskGroupId: closed }, { taskGroupId: first }],
      [{ deletedAt: AT }, { deletedAt: null }],
    ] as const) {
      fake.setShell(thread, left);
      assert.deepStrictEqual(yield* check(thread), { value: false, reads: ONE_ROW });
      fake.setShell(thread, back);
      assert.isTrue((yield* check(thread)).value, JSON.stringify(Object.keys(left)));
    }

    // Another group's room is another membership, not the old one carried along.
    fake.setShell(thread, { taskGroupId: second });
    assert.isTrue((yield* check(thread)).value);
    assert.strictEqual((yield* rooms.memberOf(thread))?.roomId, second);

    yield* rooms.close({ roomId: second });
    assert.deepStrictEqual(yield* check(thread), { value: false, reads: ONE_ROW });
    yield* rooms.open({ roomId: second });
    assert.isTrue((yield* check(thread)).value);
  }).pipe(Effect.provide(layerWithThreads(fake)));
});

it.effect("checkFamilyMember follows each change to a family at once, from its own chain", () => {
  const fake = makeFakeRoomThreads();
  return Effect.gen(function* () {
    const rooms = yield* RoomService.RoomService;
    const store = yield* RoomStore.RoomStore;
    const check = (threadId: ThreadId) => fake.countReads(rooms.checkFamilyMember!(threadId));
    const addTask = (id: string, parent: ThreadId) => {
      const task = fake.addThread(id);
      fake.setShell(task, {
        lineage: { rootThreadId: root, parentThreadId: parent, relationshipToParent: "subagent" },
      });
      return task;
    };
    const root = fake.addThread("root");
    const alone = { value: false, reads: { ...ONE_ROW, taskLists: 1 } };
    assert.deepStrictEqual(yield* check(root), alone);

    // The first task turns both into a family, before any signal and without a room.
    const task = addTask("task", root);
    const pair = { value: true, reads: { ...ONE_ROW, rows: 2, taskLists: 1 } };
    assert.deepStrictEqual(yield* check(root), pair);
    assert.deepStrictEqual(yield* check(task), pair);
    assert.deepStrictEqual(yield* check(fake.addThread("stranger")), alone);

    // A task that is gone, foreign or run by the provider itself is no family.
    for (const [gone, back] of [
      [{ archivedAt: AT }, { archivedAt: null }],
      [{ deletedAt: AT }, { deletedAt: null }],
      [{ projectId: ProjectId.make("elsewhere") }, { projectId: ProjectId.make("project") }],
      [{ creationSource: "provider" }, { creationSource: "mcp" }],
    ] as const) {
      fake.setShell(task, gone);
      assert.isFalse((yield* check(root)).value, JSON.stringify(gone));
      assert.isFalse((yield* check(task)).value, JSON.stringify(gone));
      fake.setShell(task, back);
      assert.isTrue((yield* check(root)).value);
      assert.isTrue((yield* check(task)).value);
    }

    // More tasks cost the root nothing, and a nested one only its own parents.
    const nested = addTask("nested", task);
    addTask("sibling", root);
    assert.deepStrictEqual(yield* check(root), pair);
    assert.deepStrictEqual(yield* check(nested), {
      value: true,
      reads: { ...ONE_ROW, rows: 3, taskLists: 2 },
    });

    // Following a task's change does not walk a family that never opened its room.
    const followed = yield* fake.countReads(rooms.reconcileThread(task));
    assert.strictEqual(followed.reads.groupLists, 0);
    assert.isNull(yield* store.memberOf(task, "family"));

    // Once it has one, the stored membership answers, but only while the thread is there.
    yield* rooms.readAsMember({ threadId: task, scope: "family" });
    assert.deepStrictEqual(yield* check(task), {
      value: true,
      reads: { ...ONE_ROW, rows: 2 },
    });
    fake.setShell(task, { archivedAt: AT });
    assert.isFalse((yield* check(task)).value);
    assert.isFalse((yield* check(nested)).value);
    fake.setShell(task, { archivedAt: null });
    fake.setShell(root, { archivedAt: AT });
    assert.isFalse((yield* check(task)).value);
    assert.isFalse((yield* check(root)).value);
  }).pipe(Effect.provide(layerWithThreads(fake)));
});

it.effect("a member stored before a restart is one from the first request", () => {
  const fake = makeFakeRoomThreads();
  const group = TaskGroupId.make("group:kept");
  fake.addGroup(group, "Kept");
  const thread = fake.addThread("thread-kept", { taskGroupId: group });
  const layerStore = RoomStore.layer.pipe(Layer.provideMerge(SqlitePersistence.layerMemory));
  return Effect.gen(function* () {
    const store = yield* RoomStore.RoomStore;
    const now = DateTime.formatIso(AT);
    yield* store.open(group, now);
    yield* store.join({ roomId: group, threadId: thread, handle: "kept", now });
    const restarted = yield* Layer.build(
      RoomService.layer.pipe(
        Layer.provide(fake.layer),
        Layer.provide(ServerSettings.layerTest({ roomsEnabled: true })),
      ),
    );
    const rooms = Context.get(restarted, RoomService.RoomService);
    assert.deepStrictEqual(yield* fake.countReads(rooms.checkMember!(thread)), {
      value: true,
      reads: ONE_ROW,
    });
  }).pipe(Effect.scoped, Effect.provide(layerStore));
});
