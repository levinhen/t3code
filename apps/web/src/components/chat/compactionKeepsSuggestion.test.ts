import { MessageId, RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2ConversationMessage, OrchestrationV2Run } from "@t3tools/contracts/orchestrationV2";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vite-plus/test";

import { asUnstarted, compactionsAsUnstarted } from "./compactionKeepsSuggestion";
import { offeredPromptSuggestion } from "./usePromptSuggestion";

const now = DateTime.makeUnsafe("2026-12-17T00:00:00.000Z");
const threadId = ThreadId.make("thread-1");
const run = (ordinal: number, status: OrchestrationV2Run["status"]): OrchestrationV2Run => ({
  id: RunId.make(`run-${ordinal}`),
  threadId,
  ordinal,
  providerInstanceId: ProviderInstanceId.make("claudeAgent"),
  modelSelection: { instanceId: ProviderInstanceId.make("claudeAgent"), model: "claude-haiku-4-5" },
  providerThreadId: null,
  userMessageId: MessageId.make(`message-${ordinal}`),
  rootNodeId: null,
  activeAttemptId: null,
  status,
  requestedAt: now,
  startedAt: status === "queued" ? null : now,
  completedAt: status === "completed" ? now : null,
  checkpointId: null,
  contextHandoffId: null,
});
const prompt = (value: OrchestrationV2Run, text: string): OrchestrationV2ConversationMessage => ({
  id: value.userMessageId,
  threadId,
  runId: value.id,
  nodeId: null,
  role: "user",
  text,
  attachments: [],
  streaming: false,
  createdAt: now,
  updatedAt: now,
  createdBy: "user",
  creationSource: "web",
});
const summary = (value: OrchestrationV2Run) => ({
  runId: value.id,
  status: value.status,
  requestedAt: null,
  startedAt: value.startedAt === null ? null : "2026-12-17T00:00:00.000Z",
  completedAt: value.completedAt === null ? null : "2026-12-17T00:00:00.000Z",
  assistantMessageId: null,
});
const offered = (
  latest: OrchestrationV2Run,
  runs: ReadonlyArray<OrchestrationV2Run>,
  messages: ReadonlyArray<OrchestrationV2ConversationMessage>,
) => {
  const view = compactionsAsUnstarted(latest.id, runs, messages);
  const latestRun = view.latestRunCompacts ? asUnstarted(summary(latest)) : summary(latest);
  return {
    suggestion: offeredPromptSuggestion(suggestion, latestRun, view.runs),
    latestRunCompacts: view.latestRunCompacts,
  };
};

const turn = run(1, "completed");
const suggestion = { runId: turn.id, text: "run the tests" };

describe("compactionsAsUnstarted", () => {
  it("keeps the turn's suggestion while a bare /compact runs and after it ends", () => {
    for (const status of ["running", "completed", "failed"] as const) {
      const compaction = run(2, status);
      expect(
        offered(
          compaction,
          [turn, compaction],
          [prompt(turn, "Fix it"), prompt(compaction, " /COMPACT ")],
        ),
      ).toEqual({ suggestion, latestRunCompacts: true });
    }
    // Compacting twice still leaves the conversation on the same turn.
    const first = run(2, "completed");
    const second = run(3, "running");
    expect(
      offered(
        second,
        [turn, first, second],
        [prompt(turn, "Fix it"), prompt(first, "/compact"), prompt(second, "/compact")],
      ).suggestion,
    ).toBe(suggestion);
  });

  it("drops the suggestion once a compaction carries a message or one is queued behind it", () => {
    const focused = run(2, "completed");
    expect(
      offered(
        focused,
        [turn, focused],
        [prompt(turn, "Fix it"), prompt(focused, "/compact then ship it")],
      ),
    ).toEqual({ suggestion: null, latestRunCompacts: false });

    const compaction = run(2, "running");
    const queued = run(3, "queued");
    const runs = [turn, compaction, queued];
    const messages = [
      prompt(turn, "Fix it"),
      prompt(compaction, "/compact"),
      prompt(queued, "Ship it"),
    ];
    expect(offered(queued, runs, messages)).toEqual({ suggestion: null, latestRunCompacts: false });
    // Unchanged runs keep their identity, so the memoized composer skips streamed messages.
    expect(compactionsAsUnstarted(queued.id, runs, messages).runs).toBe(runs);
  });

  it("waits for detail to include the compaction run before vouching for it", () => {
    const compaction = run(2, "running");
    expect(offered(compaction, [turn], [prompt(turn, "Fix it")]).suggestion).toBeNull();
  });
});
