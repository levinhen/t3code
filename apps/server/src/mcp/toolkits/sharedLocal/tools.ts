import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Schema from "effect/Schema";
import { McpSchema, Tool, Toolkit } from "effect/ai";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as ThreadManagement from "../../../orchestration-v2/ThreadManagementService.ts";
import * as Project from "../../../project/ProjectService.ts";

const common = {
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagement.ThreadManagementService,
    Project.ProjectService,
    SecureRandom.SecureRandom,
  ],
  success: Schema.Struct({
    output: Schema.String,
    exitCode: Schema.Number,
    truncated: Schema.Boolean,
  }),
};

const Catalog = Tool.make("t3_shared_tools", {
  ...common,
  description:
    "Discover host-managed tools configured for THIS project (including internal CLI and service adapters). Returns their available operations, usage and approval requirements. Credentials are handled by the host, never supplied in tool arguments.",
  parameters: Schema.Struct({
    query: Schema.optionalKey(Schema.String),
  }),
})
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenUnlessSharedLocalProject);

const parameters = {
  operation: Schema.String,
  arguments: Schema.Record(Schema.String, Schema.Unknown),
};

const Query = Tool.make("t3_shared_query", {
  ...common,
  description:
    "Run a read-only host-managed project operation. Look up its exact name and arguments with t3_shared_tools first. No shell commands or credentials.",
  parameters: Schema.Struct(parameters),
})
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenUnlessSharedLocalProject);

const Action = Tool.make("t3_shared_action", {
  ...common,
  description:
    "Run a host-managed project action with side effects. Use only when the user authorized the specific action and target, and give a concrete reason. Full-access/default local thread only. Discover supported actions via t3_shared_tools; never pass credentials.",
  parameters: Schema.Struct({ ...parameters, reason: Schema.String }),
})
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, true)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenUnlessSharedLocalProject);

export const SharedLocalToolkit = Toolkit.make(Catalog, Query, Action);
