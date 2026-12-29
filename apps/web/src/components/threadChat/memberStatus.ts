import type { OrchestrationV2ProjectedTurnItem } from "@t3tools/contracts/orchestrationV2";
import { deriveThreadContextUsage } from "@t3tools/client-runtime/state/context-usage";
import type { ThreadStructure } from "@t3tools/client-runtime/state/models";
import {
  resolveThreadProviderSession,
  threadCanSteer,
} from "@t3tools/client-runtime/state/thread-workflows";
import * as DateTime from "effect/DateTime";

/** Where one agent's thread is, and how full its context is. */
export interface MemberStatus {
  readonly phase: "idle" | "working" | "waiting";
  /** The tool call it is on; null while it thinks or writes. */
  readonly action: OrchestrationV2ProjectedTurnItem | null;
  /** Whether a message to it now joins the work under way instead of waiting for it to finish. */
  readonly steerable: boolean;
  /** When it last finished, in milliseconds. */
  readonly answeredAt: number | null;
  readonly usedTokens: number | null;
  readonly limit: number | null;
  readonly usedPercent: number | null;
}

export function deriveMemberStatus(projection: ThreadStructure): MemberStatus {
  const open = projection.runs.filter((run) => run.completedAt === null && run.status !== "queued");
  const last = projection.visibleTurnItems.at(-1);
  const usage = deriveThreadContextUsage(projection, projection.visibleTurnItems);
  const phase =
    open.length === 0
      ? "idle"
      : open.some((run) => run.status === "waiting")
        ? "waiting"
        : "working";
  const turns = resolveThreadProviderSession(projection)?.capabilities.turns;
  const answered = projection.runs.flatMap((run) =>
    run.completedAt === null ? [] : [DateTime.toEpochMillis(run.completedAt)],
  );
  return {
    phase,
    action:
      open.length === 0 ||
      last === undefined ||
      last.item.type === "assistant_message" ||
      last.item.type === "reasoning"
        ? null
        : { ...last, item: last.item },
    // The server never cuts off a member's work to deliver a message; one that would waits.
    steerable:
      phase === "working" &&
      turns?.supportsActiveSteering === true &&
      turns.activeSteeringInterruptsTools !== true &&
      threadCanSteer(projection, {
        compactCommandIsActive: false,
        compactionRunning: false,
        activeRunId: open.at(-1)!.id,
      }),
    answeredAt: answered.length === 0 ? null : Math.max(...answered),
    usedTokens: usage?.window.usedTokens ?? null,
    limit: usage?.limit ?? null,
    usedPercent: usage?.usedPercent ?? null,
  };
}

export function sameMemberStatus(a: MemberStatus | null, b: MemberStatus | null): boolean {
  if (a === null || b === null) return a === b;
  return (
    a.phase === b.phase &&
    a.action?.item === b.action?.item &&
    a.steerable === b.steerable &&
    a.answeredAt === b.answeredAt &&
    a.usedTokens === b.usedTokens &&
    a.limit === b.limit &&
    a.usedPercent === b.usedPercent
  );
}
