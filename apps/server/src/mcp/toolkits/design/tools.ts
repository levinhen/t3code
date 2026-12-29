import { ThreadId, TrimmedNonEmptyString } from "@t3tools/contracts/baseSchemas";
import { DESIGN_SCREENS_MAX, DesignScreen } from "@t3tools/contracts/designs";
import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import * as Schema from "effect/Schema";
import { McpSchema, Tool, Toolkit } from "effect/ai";

import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";

const DesignScreensTool = Tool.make("t3_design_screens", {
  description:
    "Design several screens of an app or site on one canvas the user watches in this thread: you organize, one sub makes each screen as an HTML page, and the user talks to a screen's sub by selecting it. Only when the user asks to design or mock up two or more screens. Not for one page, and not for building screens in the project's code. First call: the whole list; empty frames show at once. Then start the subs with `t3_dispatch`, one item per screen with its name in `screen`; `next` says which. Call again with the whole list to add, drop, reorder or describe screens differently: a screen keeps its page while it keeps its name.",
  parameters: Schema.Struct({
    title: TrimmedNonEmptyString.check(Schema.isMaxLength(80)).annotate({
      description: "What the screens belong to, in the user's language.",
    }),
    screens: Schema.Array(
      Schema.Struct({
        name: DesignScreen.fields.name.annotate({
          description: "Short label for its frame, in the user's language, such as “Sign in”.",
        }),
        purpose: DesignScreen.fields.purpose.annotate({
          description: "One line: what the user does there.",
        }),
      }),
    ).check(Schema.isMinLength(2), Schema.isMaxLength(DESIGN_SCREENS_MAX)),
    lead: Schema.optional(
      Schema.NullOr(DesignScreen.fields.name).annotate({
        description:
          "The screen that sets the look, the one with the most typical parts: its sub makes three directions, the user picks one, and the others follow it. Leave out only when the look is given already, or the user wants no choice.",
      }),
    ),
  }),
  success: Schema.Struct({
    folder: Schema.String,
    screens: Schema.Array(
      Schema.Struct({ name: Schema.String, childThreadId: Schema.NullOr(ThreadId) }),
    ),
    next: Schema.String,
  }),
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
  ],
})
  .annotate(Tool.Title, "Open the design canvas")
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const DesignReviewTool = Tool.make("t3_design_review", {
  description:
    "After saving a canvas round call once with {}. Only pass criticism to remember an explicit visual flaw across designs. Quote the user's current words exactly, one self-contained line up to 160 characters, no private or project details. Never infer from picks, praise, edits or discarded drafts.",
  parameters: Schema.Struct({
    criticism: Schema.optionalKey(
      TrimmedNonEmptyString.check(Schema.isMaxLength(160), Schema.isPattern(/^[^\r\n]+$/u)),
    ),
  }),
  success: Schema.Struct({
    criticisms: Schema.Array(Schema.String),
    saved: Schema.Boolean,
    next: Schema.String,
  }),
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
  ],
})
  .annotate(Tool.Title, "Check design feedback")
  .annotate(Tool.Destructive, false)
  .annotate(Tool.OpenWorld, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

export const DesignToolkit = Toolkit.make(DesignScreensTool, DesignReviewTool);
