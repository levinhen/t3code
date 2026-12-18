import { assert, it } from "@effect/vitest";
import { EventId, ProjectId, TaskGroupId, ThreadId } from "@t3tools/contracts";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import * as ProjectStore from "../orchestration-v2/ProjectStore.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as Backlog from "./Backlog.ts";

let nextByte = 0;
const random = SecureRandom.make((size) => new Uint8Array(size).fill(++nextByte));

const layer = Backlog.layer.pipe(
  Layer.provideMerge(ProjectStore.layer),
  Layer.provide(Layer.succeed(SecureRandom.SecureRandom, random)),
  Layer.provideMerge(SqlitePersistence.layerMemory),
);

const projectId = ProjectId.make("project-1");

// The layer, and so the database, is shared by every test below.
const createProject = Effect.flatMap(ProjectStore.ProjectStoreV2, (projects) =>
  Effect.flatMap(projects.get(projectId), (existing) =>
    Option.isSome(existing)
      ? Effect.void
      : projects.apply({
          sequence: 0,
          eventId: EventId.make("created:project-1"),
          aggregateKind: "project",
          aggregateId: projectId,
          occurredAt: DateTime.formatIso(DateTime.makeUnsafe(0)),
          commandId: null,
          causationEventId: null,
          correlationId: null,
          metadata: {},
          type: "project.created",
          payload: {
            projectId,
            title: "Project",
            workspaceRoot: "/work/project-1",
            defaultModelSelection: null,
            scripts: [],
            createdAt: DateTime.formatIso(DateTime.makeUnsafe(0)),
            updatedAt: DateTime.formatIso(DateTime.makeUnsafe(0)),
          },
        }),
  ),
);

it.layer(layer)("Backlog", (it) => {
  it.effect("adds items, lists newest first and removes one, returning it for undo", () =>
    Effect.gen(function* () {
      yield* createProject;
      const backlog = yield* Backlog.Backlog;
      const first = yield* backlog.add({ text: "Ship the mobile tab", projectId });
      yield* TestClock.adjust("1 second");
      const second = yield* backlog.add({
        text: "Check the deploy",
        projectId,
        taskGroupId: TaskGroupId.make("group-1"),
        sourceThreadId: ThreadId.make("thread-1"),
      });
      assert.deepStrictEqual(second.taskGroupId, TaskGroupId.make("group-1"));
      assert.deepStrictEqual(second.sourceThreadId, ThreadId.make("thread-1"));

      assert.deepStrictEqual(
        (yield* backlog.list()).items.map((item) => item.text),
        ["Check the deploy", "Ship the mobile tab"],
      );

      const removed = yield* backlog.remove({ id: first.id });
      assert.deepStrictEqual(removed.item, first);
      assert.deepStrictEqual((yield* backlog.remove({ id: first.id })).item, null);
      assert.deepStrictEqual(
        (yield* backlog.list()).items.map((item) => item.id),
        [second.id],
      );
    }),
  );

  it.effect("refuses an item for a project the server does not have", () =>
    Effect.gen(function* () {
      const backlog = yield* Backlog.Backlog;
      const error = yield* backlog
        .add({ text: "Lost", projectId: ProjectId.make("missing") })
        .pipe(Effect.flip);
      assert.strictEqual(error.reason, "unknown-project");
    }),
  );

  it.effect("streams the list again after each change", () =>
    Effect.gen(function* () {
      yield* createProject;
      const backlog = yield* Backlog.Backlog;
      const before = (yield* backlog.list()).items.length;
      const opened = yield* Deferred.make<void>();
      const fiber = yield* backlog.subscribe().pipe(
        Stream.tap(() => Deferred.succeed(opened, undefined)),
        Stream.take(2),
        Stream.runCollect,
        Effect.forkChild,
      );
      yield* Deferred.await(opened);
      yield* backlog.add({ text: "Streamed", projectId });
      const snapshots = yield* Fiber.join(fiber);
      assert.deepStrictEqual(
        snapshots.map((snapshot) => snapshot.items.length),
        [before, before + 1],
      );
    }),
  );
});
