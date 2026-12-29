import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import { SEND_TO_USER_MAX_LENGTH, SEND_TO_USER_TOOL_NAME } from "@t3tools/shared/toolOutput";
import * as Schema from "effect/Schema";
import * as McpSchema from "effect/ai/McpSchema";
import * as Tool from "effect/ai/Tool";
import * as Toolkit from "effect/ai/Toolkit";

import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";

// Claude 5.1+ returns text written before a tool call only as a short summary; tool input arrives intact.
// It affects only the caller's thread, so read-only sandboxes and plan mode may use it.
const SendToUserTool = Tool.make(SEND_TO_USER_TOOL_NAME, {
  description:
    "Show the user a Markdown message in this thread, exactly as written, before your turn ends. Use it for content the user must read in full mid-turn, such as a draft, a code block, or what a question you are about to ask refers to. Don't repeat it in your reply.",
  parameters: Schema.Struct({
    message: Schema.String.check(
      Schema.isMinLength(1),
      Schema.isMaxLength(SEND_TO_USER_MAX_LENGTH),
    ).annotate({ description: "Markdown, shown verbatim." }),
  }),
  success: Schema.Struct({
    sentMessage: Schema.String,
    message: Schema.String,
  }),
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
  ],
})
  .annotate(Tool.Title, "Send a message to the user")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, false)
  .annotate(Tool.OpenWorld, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients)
  // Claude Code defers MCP tools behind ToolSearch; Anthropic says to declare this from the first request.
  .annotate(Tool.Meta, { "anthropic/alwaysLoad": true });

export const SUGGEST_NEXT_STEP_MAX_LENGTH = 200;

// Shown on the caller's composer once its run completes; only the caller's thread sees them.
const SuggestNextStepsTool = Tool.make("suggest_next_steps", {
  description:
    "When you end your turn and the user would most likely just tell you to go ahead, such as with what you proposed, offer that step. T3 Code shows the steps on a card after your turn, where one click sends a step. Call it just before your final message, which still says what you propose. Skip it for optional extras, and when the next step needs the user's own words: a check, a decision or an answer.",
  parameters: Schema.Struct({
    steps: Schema.Array(
      Schema.Struct({
        prompt: Schema.String.check(
          Schema.isMinLength(1),
          Schema.isMaxLength(SUGGEST_NEXT_STEP_MAX_LENGTH),
        ).annotate({
          description:
            "What the user would send, short and in their language, such as 做吧 or 跑一下测试. A slash command such as /compact works too. Never say the user did something, and add no caution they didn't ask for.",
        }),
        newThread: Schema.optionalKey(
          Schema.Boolean.annotate({
            description:
              "True for separate work better done in a new thread; the user gets a new thread with this prompt in its composer.",
          }),
        ),
      }),
    )
      .check(Schema.isMinLength(1), Schema.isMaxLength(3))
      .annotate({ description: "One to three steps, the most likely first." }),
  }),
  success: Schema.Struct({ message: Schema.String }),
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
  ],
})
  .annotate(Tool.Title, "Suggest the user's next steps")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients)
  .annotate(Tool.Meta, { "anthropic/alwaysLoad": true });

export const MessageToolkit = Toolkit.make(SendToUserTool, SuggestNextStepsTool);
