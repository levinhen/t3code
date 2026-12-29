import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import type { OrchestratorMcpThreadReadResult } from "@t3tools/contracts/orchestratorMcp";
import {
  historicalMessage,
  limitCommandOutput,
  renderHistory,
  selectHistory,
} from "@t3tools/provider-core/server/handoffBudget";
import * as Effect from "effect/Effect";

import * as HistoryReads from "../diagnostics/HistoryReads.ts";
import type { ThreadManagementServiceShape } from "../orchestration-v2/ThreadManagementService.ts";
import { withoutWebhookUrlToken } from "../scheduledTasks/webhookUrlToken.ts";

// Covers every message of the longest threads seen; older ones are pointed at, not read.
const HANDOFF_MESSAGE_LIMIT = 1_000;
// Tool rows rank behind the conversation, so only the newest ones ever fit.
const HANDOFF_ACTIVITY_LIMIT = 40;

type Envelope = Omit<OrchestratorMcpThreadReadResult, "handoff">;

// Like an activity page, a big envelope (a huge title) must not starve the text.
function handoffBudget(maxBytes: number, envelope: Envelope): number {
  const envelopeBytes = Buffer.byteLength(JSON.stringify({ ...envelope, handoff: "" }));
  return Math.max(maxBytes - envelopeBytes, maxBytes / 2);
}

/** `t3_thread_read` with `view:"handoff"`: the provider-switch history selection, sized to one page. */
export const readThreadHandoff = Effect.fn("OrchestratorMcpService.readThreadHandoff")(
  function* (input: {
    readonly threadManagement: Pick<ThreadManagementServiceShape, "getTimelinePage">;
    readonly threadId: ThreadId;
    readonly maxBytes: number;
    readonly rollback: string;
    readonly envelope: (totalItems: number) => Envelope;
  }) {
    const observe = yield* HistoryReads.HistoryReads;
    const newest = (view: "messages" | "activity", limit: number) =>
      input.threadManagement.getTimelinePage(input.threadId, {
        beforePosition: Number.POSITIVE_INFINITY,
        limit,
        view,
      });
    const messages = yield* newest("messages", HANDOFF_MESSAGE_LIMIT);
    const activity = yield* newest("activity", HANDOFF_ACTIVITY_LIMIT);
    const rows = [
      ...new Map([...messages.items, ...activity.items].map((row) => [row.position, row])).values(),
    ].toSorted((left, right) => left.position - right.position);
    const envelope = input.envelope(messages.totalItems);
    const earliest = messages.hasEarlier ? messages.items[0]?.position : undefined;
    const coverage = [
      `Handoff of thread ${input.threadId}: its messages and latest activity, oldest first.`,
      ...(input.rollback ? [input.rollback] : []),
      ...(earliest === undefined
        ? []
        : [
            `Messages before position ${earliest} are left out; read them with view:"messages", beforePosition:${earliest}.`,
          ]),
      `Read an omitted item with t3_thread_read({threadId:"${input.threadId}",itemId:"<item ID>"}). Tool calls and their output: view:"activity".`,
    ].join("\n");
    const selected = selectHistory({
      messages: rows.flatMap((row) => {
        const message = historicalMessage(limitCommandOutput(row.item));
        if (message === null || message.text.trim() === "") return [];
        return [{ ...message, text: withoutWebhookUrlToken(message.text) }];
      }),
      coverage,
      budget: handoffBudget(input.maxBytes, envelope),
    });
    observe?.("agentHandoff", rows, selected.messages);
    return {
      ...envelope,
      handoff: renderHistory(selected.messages, selected.context),
    } satisfies OrchestratorMcpThreadReadResult;
  },
);
