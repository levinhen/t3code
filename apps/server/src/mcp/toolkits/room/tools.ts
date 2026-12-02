import { OrchestratorMcpFailure, ROOM_MESSAGE_MAX_CHARS } from "@t3tools/contracts";
import {
  ROOM_POST_TOOL_DESCRIPTION,
  ROOM_POST_TOOL_NAME,
  ROOM_READ_TOOL_DESCRIPTION,
  ROOM_READ_TOOL_NAME,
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

const RoomPostTool = Tool.make(ROOM_POST_TOOL_NAME, {
  ...shared,
  description: ROOM_POST_TOOL_DESCRIPTION,
  parameters: Schema.Struct({
    text: Schema.String.check(
      Schema.isMinLength(1),
      Schema.isMaxLength(ROOM_MESSAGE_MAX_CHARS),
    ).annotate({
      description: "Self-contained: what you need or did, with files, branch, commit.",
    }),
    kind: Schema.Literals(["notify", "request"]),
    mentions: Schema.optionalKey(
      Schema.Union([Schema.Literal("all"), Schema.Array(Schema.String)]).annotate({
        description: 'Handles to wake, without "@", or "all". Text mentions wake no one.',
      }),
    ),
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
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenUnlessRoomMember);

const RoomReadTool = Tool.make(ROOM_READ_TOOL_NAME, {
  ...shared,
  description: ROOM_READ_TOOL_DESCRIPTION,
  parameters: Schema.Struct({
    beforeSeq: Schema.optionalKey(Schema.Int.check(Schema.isGreaterThanOrEqualTo(1))),
    seq: Schema.optionalKey(Schema.Int.check(Schema.isGreaterThanOrEqualTo(1))),
    limit: Schema.optionalKey(
      Schema.Int.check(Schema.isGreaterThanOrEqualTo(1), Schema.isLessThanOrEqualTo(50)),
    ),
  }),
  success: Schema.Struct({
    room: Schema.String,
    you: Schema.String,
    messages: Schema.Array(Schema.String),
    earlierBeforeSeq: Schema.NullOr(Schema.Number),
  }),
})
  .annotate(Tool.Title, "Read the room")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenUnlessRoomMember);

export const RoomToolkit = Toolkit.make(RoomPostTool, RoomReadTool);
