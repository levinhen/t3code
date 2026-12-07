import { assert, it } from "@effect/vitest";
import {
  type OrchestrationTaskGroupShell,
  type OrchestrationV2ThreadShell,
  type RoomNotice,
  type RoomState,
  TaskGroupId,
  ThreadId,
  TurnItemId,
} from "@t3tools/contracts";
import { ROOM_NOTICE_CONTEXT_MAX_BYTES } from "@t3tools/provider-core/server/roomDelivery";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";

import * as McpAppModelContext from "../mcpApps/McpAppModelContext.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as TaskGroupStore from "../orchestration-v2/TaskGroupStore.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as RoomNoticeContext from "./RoomNoticeContext.ts";
import * as RoomStore from "./RoomStore.ts";

const groupId = TaskGroupId.make("group:notice");
const memberId = ThreadId.make("thread:member");
const childId = ThreadId.make("thread:child");
const outsiderId = ThreadId.make("thread:outsider");

const makeShell = (
  id: ThreadId,
  options?: {
    readonly taskGroupId?: TaskGroupId | null;
    readonly subagentOf?: ThreadId;
  },
): OrchestrationV2ThreadShell =>
  ({
    id,
    deletedAt: null,
    archivedAt: null,
    taskGroupId: options?.taskGroupId ?? null,
    lineage:
      options?.subagentOf === undefined
        ? { parentThreadId: null, relationshipToParent: null, rootThreadId: id }
        : {
            parentThreadId: options.subagentOf,
            relationshipToParent: "subagent",
            rootThreadId: options.subagentOf,
          },
  }) as OrchestrationV2ThreadShell;

const groupShell = (archivedAt: string | null = null): OrchestrationTaskGroupShell => ({
  id: groupId,
  title: "Webhook retries",
  hasCustomTitle: true,
  color: "blue",
  pinnedAt: null,
  pinOrderKey: null,
  archivedAt,
  createdAt: "2026-12-07T00:00:00.000Z",
  updatedAt: "2026-12-07T00:00:00.000Z",
});

const makeLayer = (state: {
  readonly roomStatus: "open" | "closed" | null;
  readonly notice: RoomNotice | null;
  readonly groupArchivedAt?: string | null;
}) => {
  const shells = new Map<ThreadId, OrchestrationV2ThreadShell>([
    [memberId, makeShell(memberId, { taskGroupId: groupId })],
    [childId, makeShell(childId, { subagentOf: memberId })],
    [outsiderId, makeShell(outsiderId)],
  ]);
  return RoomNoticeContext.layer.pipe(
    Layer.provide(
      Layer.mergeAll(
        McpAppModelContext.layerEmpty,
        Layer.mock(ProjectionStore.ProjectionStoreV2)({
          getThreadShell: (threadId) => Effect.succeed(shells.get(threadId) ?? null),
        }),
        Layer.mock(TaskGroupStore.TaskGroupStore)({
          getShell: (id) =>
            Effect.succeed(
              id === groupId
                ? Option.some(groupShell(state.groupArchivedAt ?? null))
                : Option.none(),
            ),
        }),
        Layer.mock(RoomStore.RoomStore)({
          getState: (roomId) =>
            Effect.succeed(
              roomId === groupId && state.roomStatus !== null
                ? ({ status: state.roomStatus } as RoomState)
                : null,
            ),
          getNotice: (roomId) => Effect.succeed(roomId === groupId ? state.notice : null),
        }),
      ),
    ),
  );
};

it.effect("omits room_notice before any notice is set, outside open rooms, or after archive", () =>
  Effect.gen(function* () {
    const empty = yield* Effect.provide(
      Effect.flatMap(McpAppModelContext.McpAppModelContext, (ctx) =>
        McpAppModelContext.forProvider(ctx, memberId),
      ),
      makeLayer({
        roomStatus: "open",
        notice: { text: "", revision: 0, updatedAt: null },
      }),
    );
    assert.deepEqual(empty, []);

    const closed = yield* Effect.provide(
      Effect.flatMap(McpAppModelContext.McpAppModelContext, (ctx) =>
        McpAppModelContext.forProvider(ctx, memberId),
      ),
      makeLayer({
        roomStatus: "closed",
        notice: {
          text: "Entry: src/webhooks/worker.ts",
          revision: 1,
          updatedAt: "2026-12-07T01:00:00.000Z",
        },
      }),
    );
    assert.deepEqual(closed, []);

    const archived = yield* Effect.provide(
      Effect.flatMap(McpAppModelContext.McpAppModelContext, (ctx) =>
        McpAppModelContext.forProvider(ctx, memberId),
      ),
      makeLayer({
        roomStatus: "open",
        groupArchivedAt: "2026-12-07T02:00:00.000Z",
        notice: {
          text: "Entry: src/webhooks/worker.ts",
          revision: 1,
          updatedAt: "2026-12-07T01:00:00.000Z",
        },
      }),
    );
    assert.deepEqual(archived, []);

    const outsider = yield* Effect.provide(
      Effect.flatMap(McpAppModelContext.McpAppModelContext, (ctx) =>
        McpAppModelContext.forProvider(ctx, outsiderId),
      ),
      makeLayer({
        roomStatus: "open",
        notice: {
          text: "Entry: src/webhooks/worker.ts",
          revision: 1,
          updatedAt: "2026-12-07T01:00:00.000Z",
        },
      }),
    );
    assert.deepEqual(outsider, []);
  }),
);

it.effect("formats editable notice for room members and read-only notice for subagents", () =>
  Effect.gen(function* () {
    const populated = makeLayer({
      roomStatus: "open",
      notice: {
        text: "Webhooks: src/webhooks/worker.ts; notes: /state/task-groups/g1/webhooks.md",
        revision: 2,
        updatedAt: "2026-12-07T01:30:00.000Z",
      },
    });

    const memberEntries = yield* Effect.provide(
      Effect.flatMap(McpAppModelContext.McpAppModelContext, (ctx) =>
        McpAppModelContext.forProvider(ctx, memberId),
      ),
      populated,
    );
    assert.deepEqual(memberEntries, [
      {
        key: "room_notice",
        text: "Room notice (revision 2; room_set_notice changes it):\nWebhooks: src/webhooks/worker.ts; notes: /state/task-groups/g1/webhooks.md",
        updatedAt: "2026-12-07T01:30:00.000Z",
      },
    ]);

    const childEntries = yield* Effect.provide(
      Effect.flatMap(McpAppModelContext.McpAppModelContext, (ctx) =>
        McpAppModelContext.forProvider(ctx, childId),
      ),
      populated,
    );
    assert.deepEqual(childEntries, [
      {
        key: "room_notice",
        text: "Task group notice:\nWebhooks: src/webhooks/worker.ts; notes: /state/task-groups/g1/webhooks.md",
        updatedAt: "2026-12-07T01:30:00.000Z",
      },
    ]);

    // Clearing a non-zero revision tells room members it was cleared and leaves subagents quiet.
    const cleared = makeLayer({
      roomStatus: "open",
      notice: { text: "", revision: 3, updatedAt: "2026-12-07T02:00:00.000Z" },
    });
    const clearedMember = yield* Effect.provide(
      Effect.flatMap(McpAppModelContext.McpAppModelContext, (ctx) =>
        McpAppModelContext.forProvider(ctx, memberId),
      ),
      cleared,
    );
    assert.equal(
      clearedMember[0]?.text,
      "Room notice (revision 3; room_set_notice changes it): (empty)",
    );
    const clearedChild = yield* Effect.provide(
      Effect.flatMap(McpAppModelContext.McpAppModelContext, (ctx) =>
        McpAppModelContext.forProvider(ctx, childId),
      ),
      cleared,
    );
    assert.deepEqual(clearedChild, []);
  }),
);

it.effect(
  "clips multi-byte UTF-8 notices within the context byte budget and keeps mcp_app keys",
  () =>
    Effect.gen(function* () {
      const longChinese = "架构索引：webhook队列与重试入口。".repeat(200);
      const layer = RoomNoticeContext.layer.pipe(
        Layer.provide(
          Layer.mergeAll(
            Layer.succeed(
              McpAppModelContext.McpAppModelContext,
              McpAppModelContext.McpAppModelContext.of({
                set: () => Effect.void,
                forThread: () =>
                  Effect.succeed([
                    {
                      itemId: TurnItemId.make("item-1"),
                      server: "todos",
                      tool: "list",
                      text: "Selected item",
                      updatedAt: "2026-12-07T00:00:00.000Z",
                    },
                  ]),
              }),
            ),
            Layer.mock(ProjectionStore.ProjectionStoreV2)({
              getThreadShell: () => Effect.succeed(makeShell(memberId, { taskGroupId: groupId })),
            }),
            Layer.mock(TaskGroupStore.TaskGroupStore)({
              getShell: () => Effect.succeedSome(groupShell()),
            }),
            Layer.mock(RoomStore.RoomStore)({
              getState: () => Effect.succeed({ status: "open" } as RoomState),
              getNotice: () =>
                Effect.succeed({
                  text: longChinese,
                  revision: 4,
                  updatedAt: "2026-12-07T03:00:00.000Z",
                }),
            }),
          ),
        ),
        Layer.provide(SqlitePersistence.layerMemory),
      );
      const entries = yield* Effect.provide(
        Effect.flatMap(McpAppModelContext.McpAppModelContext, (ctx) =>
          McpAppModelContext.forProvider(ctx, memberId),
        ),
        layer,
      );
      assert.equal(entries.length, 2);
      assert.equal(entries[0]?.key, "mcp_app_item-1");
      assert.equal(entries[1]?.key, "room_notice");
      assert.include(entries[1]!.text, "… (cut; room_read for all of it)");
      assert.notInclude(entries[1]!.text, "\uFFFD");
      assert.isBelow(
        Buffer.byteLength(entries[1]!.text, "utf8"),
        ROOM_NOTICE_CONTEXT_MAX_BYTES + 200,
      );
    }),
);
