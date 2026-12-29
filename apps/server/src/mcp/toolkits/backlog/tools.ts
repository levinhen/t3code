import { BACKLOG_ITEM_MAX_CHARS } from "@t3tools/contracts/backlog";
import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import * as Schema from "effect/Schema";
import { McpSchema, Tool, Toolkit } from "effect/ai";

import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";

// The "To start" column of the user's status board. Agents file only what the user puts off, so
// the list stays the user's own.
const BacklogTool = Tool.make("t3_backlog", {
  description:
    "The user's To start list on T3 Code's Status page: work they mean to start later. add: when the user asks to save something for later, file `text` as a short prompt in their language; it goes under your thread's project and task group. When they say when to come back to it, set `remindAt` (ISO 8601 with offset): the item reminds them then, so no schedule_task. Don't file your own ideas. list. remind `itemId` with a new `remindAt`, or null to clear. remove `itemId` once the work is started or dropped.",
  parameters: Schema.Struct({
    action: Schema.Literals(["list", "add", "remind", "remove"]),
    text: Schema.optionalKey(
      Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(BACKLOG_ITEM_MAX_CHARS)),
    ),
    itemId: Schema.optionalKey(Schema.String),
    remindAt: Schema.optionalKey(Schema.NullOr(Schema.String)),
  }),
  success: Schema.Struct({
    items: Schema.optionalKey(
      Schema.Array(
        Schema.Struct({
          itemId: Schema.String,
          text: Schema.String,
          projectId: Schema.String,
          createdAt: Schema.String,
          remindAt: Schema.optionalKey(Schema.String),
        }),
      ),
    ),
    itemId: Schema.optionalKey(Schema.String),
    message: Schema.String,
  }),
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
  ],
})
  .annotate(Tool.Title, "Manage the user's To start list")
  .annotate(Tool.Destructive, false)
  .annotate(Tool.OpenWorld, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

export const BacklogToolkit = Toolkit.make(BacklogTool);
