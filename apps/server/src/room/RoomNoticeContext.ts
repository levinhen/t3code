import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import { isDelegatedAppThread, isListedThreadLineage } from "@t3tools/contracts/orchestrationV2";
import { formatRoomNoticeContext } from "@t3tools/provider-core/server/roomDelivery";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";

import * as McpAppModelContext from "../mcpApps/McpAppModelContext.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as TaskGroupStore from "../orchestration-v2/TaskGroupStore.ts";
import * as RoomStore from "./RoomStore.ts";

export const ROOM_NOTICE_CONTEXT_KEY = "room_notice";

/**
 * Enriches per-turn model context with the task group's open room notice, so single-thread turns
 * and delegated children see the shared index without changing the session's system prompt.
 */
export const layer: Layer.Layer<
  McpAppModelContext.McpAppModelContext,
  never,
  | McpAppModelContext.McpAppModelContext
  | ProjectionStore.ProjectionStoreV2
  | TaskGroupStore.TaskGroupStore
  | RoomStore.RoomStore
> = Layer.effect(
  McpAppModelContext.McpAppModelContext,
  Effect.gen(function* () {
    const base = yield* McpAppModelContext.McpAppModelContext;
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    const taskGroups = yield* TaskGroupStore.TaskGroupStore;
    const rooms = yield* RoomStore.RoomStore;

    const noticeEntryFor = Effect.fn("RoomNoticeContext.noticeEntryFor")(
      function* (threadId: ThreadId) {
        const shell = yield* projections.getThreadShell(threadId);
        if (shell === null || shell.deletedAt !== null || shell.archivedAt !== null) return null;
        const taskGroupId =
          shell.taskGroupId ??
          (isListedThreadLineage(shell.lineage)
            ? null
            : ((yield* projections.getThreadShell(shell.lineage.rootThreadId))?.taskGroupId ??
              null));
        if (taskGroupId === null) return null;
        const group = yield* taskGroups.getShell(taskGroupId);
        if (Option.isNone(group) || group.value.archivedAt !== null) return null;
        const state = yield* rooms.getState(taskGroupId);
        if (state?.status !== "open") return null;
        const notice = yield* rooms.getNotice(taskGroupId);
        if (notice === null) return null;
        const roomMember =
          shell.taskGroupId != null &&
          isListedThreadLineage(shell.lineage) &&
          !isDelegatedAppThread(shell);
        const text = formatRoomNoticeContext(notice, { roomMember });
        if (text === null) return null;
        return {
          itemId: ROOM_NOTICE_CONTEXT_KEY,
          server: "",
          tool: "",
          text,
          updatedAt: notice.updatedAt ?? group.value.updatedAt,
        } satisfies McpAppModelContext.McpAppModelContextEntry;
      },
      Effect.catch((cause) =>
        Effect.logWarning("Could not read the task group's room notice for turn context.", {
          cause,
        }).pipe(Effect.as(null)),
      ),
    );

    return McpAppModelContext.McpAppModelContext.of({
      set: base.set,
      forThread: Effect.fn("RoomNoticeContext.forThread")(function* (threadId: ThreadId) {
        const [entries, noticeEntry] = yield* Effect.all([
          base.forThread(threadId),
          noticeEntryFor(threadId),
        ]);
        return noticeEntry === null ? entries : [...entries, noticeEntry];
      }),
    });
  }),
);
