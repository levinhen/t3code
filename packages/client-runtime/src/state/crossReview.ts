import type { RunId } from "@t3tools/contracts/baseSchemas";
import type { ModelCapabilities } from "@t3tools/contracts/model";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import { isOrchestrationV2WorkActive, type OrchestrationV2Run } from "@t3tools/contracts/orchestrationV2";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { getProviderOptionDescriptors } from "@t3tools/shared/model";

import { isReasoningSelect } from "../modelTraits.ts";
import type { ThreadStructure } from "./models.ts";
import type { ThreadCheckpointSummary } from "./threadCheckpoints.ts";
import { turnHasChanges } from "./threadRepositories.ts";

/** Marks the message that asks a thread's agent for a cross-vendor review, so clients can find it. */
export const CROSS_REVIEW_MESSAGE_ID_PREFIX = "message:cross-review:";

type CrossReviewThread = Pick<ThreadStructure, "runs" | "messages" | "subagents" | "turnItems">;

const isTurnActive = (run: OrchestrationV2Run) =>
  run.status === "preparing" ||
  run.status === "starting" ||
  run.status === "running" ||
  run.status === "waiting";

/**
 * Whether the thread has changes no other model has reviewed: `now`, `after-turn` while its agent
 * still works, or null when there are none or a review of them is queued or running.
 *
 * Reported findings are judged, and some of them fixed, in turns the review itself wakes. Only
 * the next turn someone asks for counts as new work, or every review would ask for another.
 */
export function crossReviewOffer(
  thread: CrossReviewThread,
  checkpoints: ReadonlyArray<Pick<ThreadCheckpointSummary, "runId" | "files" | "repositories">>,
): "now" | "after-turn" | null {
  const runs = thread.runs.filter((run) => run.status !== "rolled_back");
  runs.sort((left, right) => left.ordinal - right.ordinal);
  const reviewRunIds = new Set<RunId>();
  const automaticMessageIds = new Set<string>();
  for (const message of thread.messages) {
    if (message.notification !== undefined || message.delegatedCompletion !== undefined) {
      automaticMessageIds.add(message.id);
    }
    // A queued request steered into the running turn belongs to that turn.
    if (message.runId !== null && message.id.startsWith(CROSS_REVIEW_MESSAGE_ID_PREFIX)) {
      reviewRunIds.add(message.runId);
    }
  }

  let firstUnreviewed = 0;
  for (let index = runs.length - 1; index >= 0; index -= 1) {
    const run = runs[index]!;
    if (
      !reviewRunIds.has(run.id) &&
      !run.userMessageId.startsWith(CROSS_REVIEW_MESSAGE_ID_PREFIX)
    ) {
      continue;
    }
    if (run.status === "queued" || isTurnActive(run)) return null;
    const reviewers = thread.subagents.filter((subagent) => subagent.runId === run.id);
    if (reviewers.some((subagent) => isOrchestrationV2WorkActive(subagent.status))) return null;
    // A request that was stopped, or never reached a reviewer, reviewed nothing.
    if (!reviewers.some((subagent) => subagent.status === "completed")) continue;
    const next = runs.findIndex(
      (candidate, candidateIndex) =>
        candidateIndex > index &&
        !automaticMessageIds.has(candidate.userMessageId) &&
        candidate.restartContinuationOfRunId === undefined &&
        candidate.manualContinuationOfRunId === undefined &&
        candidate.usageLimitContinuationOfRunId === undefined,
    );
    if (next === -1) return null;
    firstUnreviewed = next;
    break;
  }

  const unreviewed = runs.slice(firstUnreviewed);
  const unreviewedIds = new Set(unreviewed.map((run) => run.id));
  const activeRun = unreviewed.find(isTurnActive);
  const changed =
    checkpoints.some(
      (checkpoint) => unreviewedIds.has(checkpoint.runId) && turnHasChanges(checkpoint),
    ) ||
    // The checkpoint of a turn comes with its end.
    (activeRun !== undefined &&
      thread.turnItems.some(
        (item) =>
          item.type === "file_change" && item.runId === activeRun.id && item.status === "completed",
      ));
  if (!changed) return null;
  return activeRun === undefined ? "now" : "after-turn";
}

/** Who made a model. Agents such as Cursor and OpenCode run several vendors' models. */
export function modelVendor(driver: string, model: string): string {
  const slug = model.toLowerCase();
  if (/claude|anthropic|opus|sonnet|haiku|fable/.test(slug)) return "anthropic";
  if (/gpt|openai|codex/.test(slug)) return "openai";
  if (/gemini|google/.test(slug)) return "google";
  if (driver === "claudeAgent") return "anthropic";
  if (driver === "codex") return "openai";
  if (driver === "antigravity") return "google";
  return driver;
}

const REVIEW_EFFORTS = ["xhigh", "high"];

/** A reviewer on `model` that reasons hard, where the model lets us choose. */
export function crossReviewSelection(
  instanceId: ProviderInstanceId,
  model: string,
  capabilities: ModelCapabilities | null | undefined,
): ModelSelection {
  const reasoning = getProviderOptionDescriptors({ caps: capabilities ?? {} }).find(
    isReasoningSelect,
  );
  const effort = REVIEW_EFFORTS.find((level) =>
    reasoning?.options.some((option) => option.id === level),
  );
  return reasoning === undefined || effort === undefined
    ? { instanceId, model }
    : { instanceId, model, options: [{ id: reasoning.id, value: effort }] };
}

export interface CrossReviewCandidate {
  readonly instanceId: ProviderInstanceId;
  readonly driver: string;
  readonly model: string;
  readonly capabilities: ModelCapabilities | null | undefined;
}

const PREFERRED_REVIEWER_DRIVERS = ["codex", "claudeAgent"];

/** The reviewer used until the user picks one: GPT, then Claude, then any other vendor's model. */
export function defaultCrossReviewer(
  authorVendor: string,
  candidates: ReadonlyArray<CrossReviewCandidate>,
): ModelSelection | null {
  const others = candidates.filter(
    (candidate) => modelVendor(candidate.driver, candidate.model) !== authorVendor,
  );
  const reviewer =
    PREFERRED_REVIEWER_DRIVERS.flatMap((driver) =>
      others.filter((candidate) => candidate.driver === driver),
    )[0] ?? others[0];
  return reviewer === undefined
    ? null
    : crossReviewSelection(reviewer.instanceId, reviewer.model, reviewer.capabilities);
}
