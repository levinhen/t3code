import { MessageId, NodeId, RunId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2ConversationMessage, OrchestrationV2Run, OrchestrationV2Subagent } from "@t3tools/contracts/orchestrationV2";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { describe, expect, it } from "vite-plus/test";

import {
  CROSS_REVIEW_MESSAGE_ID_PREFIX,
  crossReviewOffer,
  defaultCrossReviewer,
  modelVendor,
} from "./crossReview.ts";
import { v2Now, v2Projection } from "./orchestrationV2TestFixtures.ts";

type Turn = {
  readonly kind: "work" | "review" | "wake";
  readonly status?: OrchestrationV2Run["status"];
  readonly changes?: boolean;
  /** Edits the turn has made so far, before its checkpoint. */
  readonly editing?: boolean;
  readonly reviewer?: OrchestrationV2Subagent["status"];
};

function offer(turns: ReadonlyArray<Turn>) {
  const runs = turns.map(({ kind, status = "completed" }, index): OrchestrationV2Run => {
    const prefix = kind === "review" ? CROSS_REVIEW_MESSAGE_ID_PREFIX : "message:";
    return {
      id: RunId.make(`run-${index}`),
      threadId: v2Projection.thread.id,
      ordinal: index + 1,
      providerInstanceId: v2Projection.thread.providerInstanceId,
      modelSelection: v2Projection.thread.modelSelection,
      providerThreadId: null,
      userMessageId: MessageId.make(`${prefix}${index}`),
      rootNodeId: null,
      activeAttemptId: null,
      status,
      requestedAt: v2Now,
      startedAt: v2Now,
      completedAt: null,
      checkpointId: null,
      contextHandoffId: null,
    };
  });
  const messages = turns.map(({ kind }, index): OrchestrationV2ConversationMessage => ({
    id: runs[index]!.userMessageId,
    threadId: v2Projection.thread.id,
    runId: runs[index]!.id,
    nodeId: null,
    role: "user",
    createdBy: kind === "wake" ? "system" : "user",
    creationSource: "web",
    text: "",
    attachments: [],
    streaming: false,
    createdAt: v2Now,
    updatedAt: v2Now,
    ...(kind === "wake"
      ? { delegatedCompletion: { parentRunId: runs[0]!.id, generation: 1, taskIds: [] } }
      : {}),
  }));
  const subagents = turns.flatMap(({ reviewer }, index): OrchestrationV2Subagent[] =>
    reviewer === undefined
      ? []
      : [
          {
            id: NodeId.make(`reviewer-${index}`),
            threadId: v2Projection.thread.id,
            runId: runs[index]!.id,
            parentNodeId: NodeId.make("root"),
            origin: "app_owned",
            createdBy: "agent",
            driver: v2DriverKind,
            providerInstanceId: v2Projection.thread.providerInstanceId,
            providerThreadId: null,
            childThreadId: null,
            nativeTaskRef: null,
            prompt: "",
            title: null,
            model: null,
            status: reviewer,
            result: null,
            startedAt: v2Now,
            completedAt: null,
            updatedAt: v2Now,
          },
        ],
  );
  const turnItems = turns.flatMap(({ editing }, index) =>
    editing
      ? [
          {
            id: `edit-${index}`,
            type: "file_change",
            runId: runs[index]!.id,
            status: "completed",
          } as never,
        ]
      : [],
  );
  const checkpoints = turns.flatMap(({ changes }, index) =>
    changes
      ? [
          {
            runId: runs[index]!.id,
            files: [{ path: "a.ts", kind: "modified", additions: 1, deletions: 0 }],
          },
        ]
      : [],
  );
  return crossReviewOffer({ runs, messages, subagents, turnItems }, checkpoints);
}

const v2DriverKind = "codex" as OrchestrationV2Subagent["driver"];
const work: Turn = { kind: "work", changes: true };
const reviewed: Turn = { kind: "review", reviewer: "completed" };

describe("crossReviewOffer", () => {
  it.each<{ name: string; turns: ReadonlyArray<Turn>; expected: ReturnType<typeof offer> }>([
    { name: "nothing changed", turns: [{ kind: "work" }], expected: null },
    { name: "a finished change", turns: [work, { kind: "work" }], expected: "now" },
    {
      name: "a turn that has started editing",
      turns: [{ kind: "work", status: "running", editing: true }],
      expected: "after-turn",
    },
    {
      name: "a queued review",
      turns: [
        { kind: "work", status: "running", editing: true },
        { kind: "review", status: "queued" },
      ],
      expected: null,
    },
    {
      name: "a reviewer still at work after the asking turn ended",
      turns: [work, { kind: "review", reviewer: "running" }],
      expected: null,
    },
    {
      name: "fixes made while judging the findings",
      turns: [work, reviewed, { kind: "wake", changes: true }],
      expected: null,
    },
    {
      name: "new work after a review",
      turns: [work, reviewed, { kind: "wake" }, work],
      expected: "now",
    },
    {
      name: "a review stopped before it reached a reviewer",
      turns: [work, { kind: "review", status: "interrupted" }],
      expected: "now",
    },
    {
      name: "a stopped second review of work the first one covered",
      turns: [work, reviewed, { kind: "review", status: "interrupted" }],
      expected: null,
    },
  ])("$name: $expected", ({ turns, expected }) => {
    expect(offer(turns)).toBe(expected);
  });
});

describe("defaultCrossReviewer", () => {
  const candidate = (driver: string, model: string, levels: ReadonlyArray<string> = []) => ({
    instanceId: ProviderInstanceId.make(driver),
    driver,
    model,
    capabilities: {
      optionDescriptors: [
        {
          id: "reasoningEffort",
          label: "Reasoning",
          type: "select" as const,
          options: levels.map((id) => ({ id, label: id })),
        },
      ],
    },
  });
  const claude = candidate("claudeAgent", "claude-opus-5-6", ["low", "high", "xhigh"]);
  const codex = candidate("codex", "gpt-6.2-sol", ["medium", "high", "xhigh"]);
  const cursorOnClaude = candidate("cursor", "claude-sonnet-5-6");

  it("reviews with another vendor's model at high effort", () => {
    const all = [cursorOnClaude, claude, codex];
    expect(defaultCrossReviewer("anthropic", all)).toEqual({
      instanceId: "codex",
      model: "gpt-6.2-sol",
      options: [{ id: "reasoningEffort", value: "xhigh" }],
    });
    expect(defaultCrossReviewer("openai", all)?.instanceId).toBe("claudeAgent");
    // The same model through another agent is no second opinion.
    expect(defaultCrossReviewer("anthropic", [cursorOnClaude, claude])).toBeNull();
    expect(modelVendor("cursor", "composer-2")).toBe("cursor");
  });
});
