import type { SDKPartialAssistantMessage } from "@anthropic-ai/claude-agent-sdk";
import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import type { DesignDrafts } from "./DesignDrafts.ts";

/** Reports the file-writing calls in Claude's stream to the design drafts. */
export function followClaudeDesignDrafts(
  drafts: Option.Option<DesignDrafts["Service"]>,
  {
    threadId,
    cwd,
    event,
  }: {
    readonly threadId: ThreadId;
    readonly cwd: string | null | undefined;
    readonly event: SDKPartialAssistantMessage["event"];
  },
): Effect.Effect<void> {
  if (Option.isNone(drafts) || !cwd) return Effect.void;
  switch (event.type) {
    case "message_start":
      return drafts.value.settle(threadId);
    case "content_block_start": {
      const block = event.content_block;
      return block.type === "tool_use" && (block.name === "Write" || block.name === "Edit")
        ? drafts.value.begin({ threadId, index: event.index, id: block.id, tool: block.name, cwd })
        : Effect.void;
    }
    case "content_block_delta":
      return event.delta.type === "input_json_delta"
        ? drafts.value.append({ threadId, index: event.index, json: event.delta.partial_json })
        : Effect.void;
    case "content_block_stop":
      return drafts.value.end({ threadId, index: event.index });
    default:
      return Effect.void;
  }
}
