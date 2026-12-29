import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import { ROOM_MESSAGE_MAX_CHARS, type RoomError } from "@t3tools/contracts/room";
import { randomUuidV4 } from "@t3tools/provider-core/server/randomUuid";
import { roomPostedLine } from "@t3tools/provider-core/server/roomDelivery";
import * as Effect from "effect/Effect";

import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import { roomMessageLine } from "../../../room/roomDigest.ts";
import * as RoomService from "../../../room/RoomService.ts";
import { roomMessageIdForMcp } from "../../../room/RoomStore.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { RoomToolkit } from "./tools.ts";

/** A line a member reads in a page of `room_read`; one message read by seq comes whole. */
const PAGE_LINE_MAX_CHARS = 2_000;

const toFailure = (error: RoomError) =>
  new OrchestratorMcpFailure({
    code:
      error.reason === "invalid" || error.reason === "conflict"
        ? "invalid_request"
        : error.reason === "not-member"
          ? "capability_denied"
          : "orchestration_error",
    message:
      error.reason === "not-member"
        ? "This thread is not a member of the requested conversation. Only open task group rooms support notices. Check scope with room_read."
        : error.message,
  });

const callerThread = Effect.gen(function* () {
  const scope = yield* McpInvocationContext.McpInvocationContext;
  return yield* McpInvocationContext.requireThreadScope(scope, "This room tool");
});

const handlers = {
  room_post: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const scope = yield* callerThread;
      const rooms = yield* RoomService.RoomService;
      const threads = yield* ThreadManagementService.ThreadManagementService;
      const threadId = scope.thread.threadId;
      const shell = yield* threads.getThreadShell(threadId).pipe(
        Effect.mapError(
          () =>
            new OrchestratorMcpFailure({
              code: "orchestration_error",
              message: "The calling thread could not be read.",
            }),
        ),
      );
      if (shell === null) {
        return yield* new OrchestratorMcpFailure({
          code: "thread_not_found",
          message: "The calling thread was not found.",
        });
      }
      const key = input.clientRequestId ?? (yield* randomUuidV4);
      const posted = yield* rooms
        .postAsMember({
          threadId,
          ...(input.scope === undefined ? {} : { scope: input.scope }),
          messageId: roomMessageIdForMcp(scope.requestNamespace, key),
          text: input.text,
          kind: input.kind,
          replyTo: input.replyTo ?? null,
          sourceRunId: shell.activeRunId,
          senderLimits: { runtimeMode: shell.runtimeMode, interactionMode: shell.interactionMode },
        })
        .pipe(Effect.mapError(toFailure));
      return {
        seq: posted.message.seq,
        woken: posted.woken,
        message: roomPostedLine(posted.message.seq, posted.woken),
      };
    }),
  ),
  room_read: McpToolAccess.readsAsCaller((input) =>
    Effect.gen(function* () {
      const scope = yield* callerThread;
      const rooms = yield* RoomService.RoomService;
      const threadId = scope.thread.threadId;
      const read = yield* rooms
        .readAsMember({
          threadId,
          ...(input.scope === undefined ? {} : { scope: input.scope }),
          ...(input.beforeSeq === undefined ? {} : { beforeSeq: input.beforeSeq }),
          ...(input.seq === undefined ? {} : { seq: input.seq }),
          ...(input.limit === undefined ? {} : { limit: input.limit }),
          ...(input.query === undefined ? {} : { query: input.query }),
        })
        .pipe(Effect.mapError(toFailure));
      const maxChars = input.seq === undefined ? PAGE_LINE_MAX_CHARS : ROOM_MESSAGE_MAX_CHARS;
      return {
        room: read.roomTitle,
        scope: read.scope,
        canSetNotice: read.scope === "room",
        you: read.you,
        members: read.members,
        notice: { text: read.notice.text, revision: read.notice.revision },
        messages: read.messages.map((message) => roomMessageLine(message, threadId, maxChars)),
        earlierBeforeSeq: read.earlierSeq,
      };
    }),
  ),
  room_set_notice: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const scope = yield* callerThread;
      const rooms = yield* RoomService.RoomService;
      const notice = yield* rooms
        .setNoticeAsMember({
          threadId: scope.thread.threadId,
          text: input.text,
          expectedRevision: input.expectedRevision,
        })
        .pipe(Effect.mapError(toFailure));
      return {
        revision: notice.revision,
        message:
          notice.text.length === 0
            ? `The room notice is empty (revision ${notice.revision}).`
            : `The room notice is at revision ${notice.revision}. Threads in the task group get it on their next turn.`,
      };
    }),
  ),
} satisfies McpToolAccess.Handlers<typeof RoomToolkit.tools>;

export const layer = McpToolAccess.toLayer(RoomToolkit, handlers);
