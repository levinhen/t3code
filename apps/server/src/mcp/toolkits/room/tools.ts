import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import { ROOM_MESSAGE_MAX_CHARS, ROOM_NOTICE_MAX_BYTES } from "@t3tools/contracts/room";
import {
  ROOM_POST_TOOL_DESCRIPTION,
  ROOM_POST_TOOL_NAME,
  ROOM_READ_TOOL_DESCRIPTION,
  ROOM_READ_TOOL_NAME,
  ROOM_SET_NOTICE_TOOL_DESCRIPTION,
  ROOM_SET_NOTICE_TOOL_NAME,
} from "@t3tools/provider-core/server/roomDelivery";
import * as Schema from "effect/Schema";
import { McpSchema, Tool, Toolkit } from "effect/ai";

import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as RoomService from "../../../room/RoomService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";

const shared = {
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
    RoomService.RoomService,
  ],
};

const conversationScope = Schema.optionalKey(
  Schema.Literals(["room", "family"]).annotate({
    description:
      "Use family for the main thread and its subthreads; room for the task group. Defaults to the task group room if present, otherwise the family.",
  }),
);

const RoomPostTool = Tool.make(ROOM_POST_TOOL_NAME, {
  ...shared,
  description: ROOM_POST_TOOL_DESCRIPTION,
  parameters: Schema.Struct({
    scope: conversationScope,
    text: Schema.String.check(
      Schema.isMinLength(1),
      Schema.isMaxLength(ROOM_MESSAGE_MAX_CHARS),
    ).annotate({
      description:
        "Starts with the @handles to wake, or @all. Self-contained: what you need or did, with files, branch, commit.",
    }),
    kind: Schema.Literals(["notify", "request"]),
    replyTo: Schema.optionalKey(
      Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)).annotate({
        description: "The seq of the request this answers.",
      }),
    ),
    clientRequestId: Schema.optionalKey(
      Schema.String.annotate({ description: "Retry with the same id to post once." }),
    ),
  }),
  success: Schema.Struct({
    seq: Schema.Number,
    woken: Schema.Array(Schema.Struct({ handle: Schema.String, outcome: Schema.String })),
    message: Schema.String,
  }),
})
  .annotate(Tool.Title, "Post to the room")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenUnlessConversationMember);

const RoomReadTool = Tool.make(ROOM_READ_TOOL_NAME, {
  ...shared,
  description: ROOM_READ_TOOL_DESCRIPTION,
  parameters: Schema.Struct({
    scope: conversationScope,
    beforeSeq: Schema.optionalKey(Schema.Int.check(Schema.isGreaterThanOrEqualTo(1))),
    seq: Schema.optionalKey(Schema.Int.check(Schema.isGreaterThanOrEqualTo(1))),
    limit: Schema.optionalKey(
      Schema.Int.check(Schema.isGreaterThanOrEqualTo(1), Schema.isLessThanOrEqualTo(50)),
    ),
    query: Schema.optionalKey(
      Schema.String.check(Schema.isMaxLength(200)).annotate({
        description:
          "Only messages whose text contains every space-separated word, any case. Pages back with beforeSeq too.",
      }),
    ),
  }),
  success: Schema.Struct({
    room: Schema.String,
    scope: Schema.Literals(["room", "family"]),
    canSetNotice: Schema.Boolean,
    you: Schema.String,
    members: Schema.Array(Schema.String),
    notice: Schema.Struct({ text: Schema.String, revision: Schema.Number }),
    messages: Schema.Array(Schema.String),
    earlierBeforeSeq: Schema.NullOr(Schema.Number),
  }),
})
  .annotate(Tool.Title, "Read the room")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenUnlessConversationMember);

const RoomSetNoticeTool = Tool.make(ROOM_SET_NOTICE_TOOL_NAME, {
  ...shared,
  description: ROOM_SET_NOTICE_TOOL_DESCRIPTION,
  parameters: Schema.Struct({
    text: Schema.String.check(Schema.isMaxLength(ROOM_NOTICE_MAX_BYTES)).annotate({
      description: `The whole new notice. Empty clears it. At most ${ROOM_NOTICE_MAX_BYTES} bytes of UTF-8 (about 2,600 CJK characters).`,
    }),
    expectedRevision: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)).annotate({
      description:
        "The revision you are replacing, from the room notice line or room_read; 0 if the room never had a notice.",
    }),
  }),
  success: Schema.Struct({ revision: Schema.Number, message: Schema.String }),
})
  .annotate(Tool.Title, "Set the room notice")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenUnlessRoomMember);

export const RoomToolkit = Toolkit.make(RoomPostTool, RoomReadTool, RoomSetNoticeTool);
