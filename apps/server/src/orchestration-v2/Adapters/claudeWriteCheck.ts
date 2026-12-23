import type { HookCallback, HookCallbackMatcher } from "@anthropic-ai/claude-agent-sdk";
import type { FileWriteAttempt, FileWriteVerdict } from "@t3tools/provider-core/server/mcpSession";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

const decodeInput = Schema.decodeUnknownOption(
  Schema.Struct({
    file_path: Schema.optional(Schema.String),
    notebook_path: Schema.optional(Schema.String),
    command: Schema.optional(Schema.String),
  }),
);

/** Asks T3 Code before Claude's file tools and Bash run whether they hit another thread's edits. */
export function claudeWriteCheck(
  check: (attempt: FileWriteAttempt) => Promise<FileWriteVerdict>,
): HookCallbackMatcher {
  const beforeTool: HookCallback = async (input) => {
    if (input.hook_event_name !== "PreToolUse") return {};
    const tool = Option.getOrUndefined(decodeInput(input.tool_input));
    if (tool === undefined) return {};
    const file = tool.file_path ?? tool.notebook_path;
    const verdict = await check({
      cwd: input.cwd,
      ...(input.tool_name === "Bash"
        ? { command: tool.command ?? "" }
        : { files: file === undefined ? [] : [file] }),
      inSubagent: input.agent_id !== undefined,
    });
    switch (verdict.type) {
      case "allow":
        return {};
      case "note":
        return {
          hookSpecificOutput: {
            hookEventName: "PreToolUse",
            additionalContext: verdict.message,
          },
        };
      case "refuse":
        return {
          hookSpecificOutput: {
            hookEventName: "PreToolUse",
            permissionDecision: "deny",
            permissionDecisionReason: verdict.message,
          },
        };
    }
  };
  // Seconds; the check gives up earlier, and Claude Code then runs the tool.
  return { matcher: "Edit|Write|MultiEdit|NotebookEdit|Bash", hooks: [beforeTool], timeout: 15 };
}
