import { NodeId, TaskGroupId, TrimmedNonEmptyString } from "@t3tools/contracts/baseSchemas";
import { DesignScreen } from "@t3tools/contracts/designs";
import { OrchestratorMcpClientRequestId, OrchestratorMcpDelegateTaskInput, OrchestratorMcpDelegateTaskResult, OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import * as Digest from "effect/crypto/Digest";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as FileSystem from "effect/FileSystem";
import * as Schema from "effect/Schema";
import { McpSchema, Tool, Toolkit } from "effect/ai";

import * as ServerConfig from "../../../config.ts";
import * as ThreadLaunchService from "../../../orchestration-v2/ThreadLaunchService.ts";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as ManagedProjectFolders from "../../../project/ManagedProjectFolders.ts";
import * as ProjectService from "../../../project/ProjectService.ts";
import * as DocumentText from "../../../provider/DocumentText.ts";
import * as ProviderRegistry from "../../../provider/ProviderRegistry.ts";
import * as ServerSettings from "../../../serverSettings.ts";
import * as GitVcsDriver from "../../../vcs/GitVcsDriver.ts";
import * as RemoteDelegation from "../../../peer/RemoteDelegation.ts";
import * as LaunchNotices from "../../LaunchNotices.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as OrchestratorMcpService from "../../OrchestratorMcpService.ts";
import { ProjectToolkit } from "../project/tools.ts";

const sub = OrchestratorMcpDelegateTaskInput.fields;
const main = ProjectToolkit.tools.t3_thread_launch.parametersSchema.fields;

const Title = TrimmedNonEmptyString.check(Schema.isMaxLength(512));

export const DispatchTaskGroup = Schema.Union([
  Schema.Literals(["inherit", "none"]),
  Schema.Struct({ id: TaskGroupId }),
  Schema.Struct({
    new: Schema.Struct({
      title: Title,
      room: Schema.optional(
        Schema.Boolean.annotate({ description: "false: no room chat. Default: as the user's." }),
      ),
    }),
  }),
]);
export type DispatchTaskGroup = typeof DispatchTaskGroup.Type;

/** One flat object for both kinds, so a field of the other kind reaches the handler and is refused. */
export const DispatchItem = Schema.Struct({
  kind: Schema.Literals(["sub", "main"]).annotate({
    description:
      "'sub': a child whose result you need back; its completion wakes you. 'main': an independent top-level thread you don't wait on.",
  }),
  // Both kinds.
  title: Schema.optional(Title.annotate({ description: "Required for main." })),
  runtimeMode: sub.runtimeMode,
  interactionMode: sub.interactionMode,
  // sub only.
  task: Schema.optional(
    sub.task.annotate({
      description:
        "sub: the child's whole brief. It gets no parent history. Required for sub. With `taskId`: your next message to that sub.",
    }),
  ),
  taskId: Schema.optional(
    NodeId.annotate({
      description:
        "sub: a sub you started before. `task` goes to it instead of starting a new one; it keeps its thread, context and wake group. To continue it after its result or retry it after a failure.",
    }),
  ),
  replace: Schema.optional(
    Schema.Boolean.annotate({
      description:
        "With `taskId`: stop its current turn and do `task` instead. Default: `task` runs after its current turn.",
    }),
  ),
  screen: Schema.optional(
    DesignScreen.fields.name.annotate({
      description:
        "sub: the screen of your design canvas (`t3_design_screens`) this sub makes. T3 adds its file, the chosen look and the canvas rules to `task`, so say there what the screen shows, its states and real copy.",
    }),
  ),
  target: sub.target,
  role: sub.role,
  isolation: sub.isolation,
  wakeGroup: sub.wakeGroup,
  report: sub.report,
  // main only.
  message: main.message,
  environmentId: main.environmentId,
  projectId: main.projectId,
  scratch: main.scratch,
  generateTitle: main.generateTitle,
  modelSelection: main.modelSelection,
  workspaceStrategy: main.workspaceStrategy,
  attachments: main.attachments,
  outputSchema: main.outputSchema,
  taskGroup: Schema.optional(
    Schema.Union([DispatchTaskGroup, Schema.fromJsonString(DispatchTaskGroup)]).annotate({
      description:
        "main: the task group it joins. 'inherit' (default): yours while open. 'none'. {id}: that group. {new:{title}}: a new group; items with the same new title share it.",
    }),
  ),
});
export type DispatchItem = typeof DispatchItem.Type;

export const DispatchInput = Schema.Struct({
  tasks: Schema.Array(
    Schema.Union([DispatchItem, Schema.fromJsonString(DispatchItem)]).annotate({
      message:
        "Expected a task object. Retry with the same clientRequestId and encode each item as a JSON string inside the tasks array.",
    }),
  ).check(Schema.isMinLength(1), Schema.isMaxLength(20)),
  // Room for the `#<index>` each item's own key adds.
  clientRequestId: Schema.optional(OrchestratorMcpClientRequestId.check(Schema.isMaxLength(252))),
});
export type DispatchInput = typeof DispatchInput.Type;

export const DispatchItemError = Schema.Struct({
  kind: Schema.Literals(["sub", "main"]),
  error: Schema.Struct({ code: OrchestratorMcpFailure.fields.code, message: Schema.String }),
});
export type DispatchItemError = typeof DispatchItemError.Type;

export const DispatchSubResult = Schema.Struct({
  kind: Schema.Literal("sub"),
  ...OrchestratorMcpDelegateTaskResult.fields,
});
export type DispatchSubResult = typeof DispatchSubResult.Type;

export const DispatchMainResult = Schema.Struct({
  kind: Schema.Literal("main"),
  ...ProjectToolkit.tools.t3_thread_launch.successSchema.fields,
  taskGroupId: Schema.optional(TaskGroupId),
});
export type DispatchMainResult = typeof DispatchMainResult.Type;

export const DispatchResult = Schema.Struct({
  results: Schema.Array(Schema.Union([DispatchSubResult, DispatchMainResult, DispatchItemError])),
});
export type DispatchResult = typeof DispatchResult.Type;

const DispatchTool = Tool.make("t3_dispatch", {
  description:
    "Start agent work, one item per agent. `kind:'sub'`: a child whose result you need back. The child gets no parent history: whole brief in `task`, model in `target`. The subs you start in one turn wake you once, when all have finished; give subs a `wakeGroup` to be woken per group instead. A sub that fails or is stopped wakes you at once. Say in `report` what a sub's result must tell you. Keep `taskId` for `task_status`, `task_cancel`, and to send a sub more work with `taskId` and `task` (`replace:true` stops what it is doing first). Separate checkout or PR per child: `isolation:'worktree'`. `kind:'main'`: an independent top-level thread you don't wait on, only when the user asks for a new thread. First prompt in `message`, model in `modelSelection`; omit `projectId`, model and modes to inherit yours. A field of the other kind is refused. One result per item, in order; a failed item starts nothing, the rest still start. On error or lost reply, retry with the same `clientRequestId`. No secrets in `task` or `message`. Mention threads by `link`.",
  parameters: DispatchInput,
  success: DispatchResult,
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    LaunchNotices.LaunchNotices,
    ThreadManagementService.ThreadManagementService,
    OrchestratorMcpService.OrchestratorMcpService,
    RemoteDelegation.RemoteDelegation,
    ProjectService.ProjectService,
    ServerSettings.ServerSettingsService,
    SecureRandom.SecureRandom,
    ThreadLaunchService.ThreadLaunchService,
    ManagedProjectFolders.ManagedProjectFolders,
    GitVcsDriver.GitVcsDriver,
    FileSystem.FileSystem,
    ServerConfig.ServerConfig,
    ProviderRegistry.ProviderRegistry,
    DocumentText.DocumentText,
    Digest.Digest,
  ],
})
  .annotate(Tool.Title, "Start agents")
  .annotate(Tool.Destructive, true)
  .annotate(Tool.OpenWorld, true)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

export const DispatchToolkit = Toolkit.make(DispatchTool);
