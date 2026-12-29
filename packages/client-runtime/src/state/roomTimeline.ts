import type { RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2Run } from "@t3tools/contracts/orchestrationV2";
import { type RoomDelivery, type RoomMessage, type RoomSystemKind, type RoomWake, roomRunOwner } from "@t3tools/contracts/room";
import * as DateTime from "effect/DateTime";

import type { RoomViewState } from "./rooms.ts";

/**
 * Where one member stands on one request: waiting for it to be free, held by the budget, waiting
 * for the user's permission, on its way, being worked on, answered, or ended without an answer.
 */
/**
 * How far a woken member got. A member's request ends `replied` or `ended`; the user's message is
 * answered in the member's run, and a notify asks for nothing, so both end `done`, `interrupted`
 * or `failed` with that run.
 */
export type RoomRequestState =
  | "waiting"
  | "held"
  | "blocked"
  | "delivering"
  | "working"
  | "replied"
  | "ended"
  | "done"
  | "interrupted"
  | "failed"
  | "dropped";

export interface RoomRequestRecipient {
  readonly threadId: ThreadId;
  readonly handle: string;
  readonly state: RoomRequestState;
  /** Still in the room, so it can be woken again. */
  readonly member: boolean;
  /** T3 woke it once more because its turn ended without answering. */
  readonly reminded: boolean;
}

/** A member's handle, or the last one a departed member went by in the loaded messages. */
function handleOf(room: Pick<RoomViewState, "members" | "messages">, threadId: ThreadId): string {
  const member = room.members.find((candidate) => candidate.threadId === threadId);
  if (member !== undefined) return member.handle;
  for (let index = room.messages.length - 1; index >= 0; index--) {
    const message = room.messages[index]!;
    if (message.author.type === "agent" && message.author.threadId === threadId) {
      return message.author.handle;
    }
    if (message.systemArgs?.threadId === threadId && message.systemArgs.handle !== undefined) {
      return message.systemArgs.handle;
    }
  }
  return "member";
}

/**
 * Who a message woke, and how far each got: for a member's request, from its wakes, deliveries and
 * the replies; for the user's message, from the run each delivery started.
 */
export function roomRequestRecipients(
  message: RoomMessage,
  room: Pick<RoomViewState, "members" | "messages" | "wakes" | "deliveries">,
  memberRuns: ReadonlyArray<Pick<RoomMemberRuns, "threadId" | "runs">> = [],
): ReadonlyArray<RoomRequestRecipient> {
  const wakes = room.wakes.filter((wake) => wake.seq === message.seq);
  if (wakes.length === 0) return [];
  const latest = new Map<ThreadId, RoomWake>();
  for (const wake of wakes) {
    const previous = latest.get(wake.threadId);
    if (previous === undefined || wake.generation > previous.generation) {
      latest.set(wake.threadId, wake);
    }
  }
  const deliveries = new Map(room.deliveries.map((delivery) => [delivery.id, delivery] as const));
  return [...latest.values()].map((wake) => {
    const replied = room.messages.some(
      (candidate) =>
        candidate.replyTo === message.seq &&
        candidate.author.type === "agent" &&
        candidate.author.threadId === wake.threadId,
    );
    const delivery = wake.deliveryId === null ? undefined : deliveries.get(wake.deliveryId);
    const runs = memberRuns.find((member) => member.threadId === wake.threadId)?.runs ?? [];
    return {
      threadId: wake.threadId,
      handle: handleOf(room, wake.threadId),
      state:
        message.author.type === "user" || message.kind === "notify"
          ? runEndState(wake, delivery, runs)
          : replied
            ? "replied"
            : wakeState(wake, delivery),
      member: room.members.some((member) => member.threadId === wake.threadId),
      reminded: wake.reason === "reminder",
    };
  });
}

/** A message that asks for no reply is done when the run its delivery started, or its continuation, is. */
function runEndState(
  wake: RoomWake,
  delivery: RoomDelivery | undefined,
  runs: ReadonlyArray<OrchestrationV2Run>,
): RoomRequestState {
  const state = wakeState(wake, delivery);
  if (state !== "working" && state !== "ended") return state;
  // A steer joined a run that someone else's message started.
  let run =
    delivery?.mode === "steer"
      ? runs.find((candidate) => candidate.id === delivery.targetRunId)
      : runs.find((candidate) => candidate.userMessageId === delivery?.messageId);
  for (let hops = 0; run !== undefined && hops < runs.length; hops++) {
    const current = run;
    const next = runs.find(
      (candidate) =>
        (candidate.restartContinuationOfRunId ?? candidate.usageLimitContinuationOfRunId) ===
        current.id,
    );
    if (next === undefined) break;
    run = next;
  }
  switch (run?.status) {
    case undefined:
      // The run is not loaded; the delivery still says whether it ended.
      return state === "ended" ? "done" : "working";
    case "completed":
      return "done";
    case "failed":
      return "failed";
    case "interrupted":
    case "cancelled":
    case "rolled_back":
      return "interrupted";
    default:
      return "working";
  }
}

function wakeState(wake: RoomWake, delivery: RoomDelivery | undefined): RoomRequestState {
  switch (wake.status) {
    case "held":
      return "held";
    case "blocked":
      return "blocked";
    case "released":
      return "dropped";
    case "reserved":
    case "delivered":
      switch (delivery?.status) {
        case undefined:
        case "cancelled":
          return wake.status === "delivered" ? "ended" : "waiting";
        case "claimed":
          return "delivering";
        case "sent":
          // A sent steer is already in the turn the member is working on.
          return delivery.mode === "steer" ? "working" : "delivering";
        case "consumed":
          return "working";
        case "finished":
          return "ended";
        case "dropped":
          return "dropped";
      }
  }
}

export interface RoomMemberRuns {
  readonly threadId: ThreadId;
  readonly handle: string;
  readonly runs: ReadonlyArray<OrchestrationV2Run>;
  /** Runs that started before this are the thread's own history, not the room's. */
  readonly joinedAt: string;
}

export interface RoomTimelineMessage {
  readonly type: "message";
  readonly key: string;
  readonly at: number;
  readonly message: RoomMessage;
  readonly recipients: ReadonlyArray<RoomRequestRecipient>;
}

export type RoomTimelineEntry =
  | RoomTimelineMessage
  | {
      readonly type: "run";
      readonly key: string;
      readonly at: number;
      readonly threadId: ThreadId;
      readonly handle: string;
      readonly run: OrchestrationV2Run;
      /** False for a private turn the user started in the member's own thread. */
      readonly forRoom: boolean;
      /** Room messages this run posted: they stay with it instead of their own place in time. */
      readonly posts: ReadonlyArray<RoomTimelineMessage>;
    }
  | {
      /** Two or more joins, leaves and notice changes in a row, shown as one line. */
      readonly type: "system-group";
      readonly key: string;
      readonly at: number;
      readonly messages: ReadonlyArray<RoomTimelineMessage>;
    };

const FOLDED_SYSTEM_KINDS: ReadonlySet<RoomSystemKind> = new Set([
  "member-joined",
  "member-left",
  "notice-changed",
]);

const isFoldedSystemLine = (entry: RoomTimelineEntry): entry is RoomTimelineMessage =>
  entry.type === "message" &&
  entry.message.systemKind !== undefined &&
  FOLDED_SYSTEM_KINDS.has(entry.message.systemKind);

function foldSystemLines(
  entries: ReadonlyArray<RoomTimelineEntry>,
): ReadonlyArray<RoomTimelineEntry> {
  const folded: Array<RoomTimelineEntry> = [];
  let pending: Array<RoomTimelineMessage> = [];
  const flush = () => {
    const first = pending[0];
    if (first !== undefined) {
      folded.push(
        pending.length === 1
          ? first
          : {
              type: "system-group",
              key: `system:${first.message.seq}`,
              at: first.at,
              messages: pending,
            },
      );
    }
    pending = [];
  };
  for (const entry of entries) {
    if (isFoldedSystemLine(entry)) {
      pending.push(entry);
      continue;
    }
    flush();
    folded.push(entry);
  }
  flush();
  return folded;
}

const runStartedAt = (run: OrchestrationV2Run) =>
  DateTime.toEpochMillis(run.workStartedAt ?? run.startedAt ?? run.requestedAt);

/**
 * The room's timeline: its messages by seq, and each member's runs as blocks placed where they
 * started. Messages hold their seq order even when clocks disagree; runs slot in between. A run
 * carries the messages it posted, so another member's run never splits one member's turn. Joins,
 * leaves and notice changes in a row fold into one entry, so they don't bury the conversation.
 */
export function buildRoomTimeline(input: {
  readonly room: RoomViewState;
  readonly memberRuns: ReadonlyArray<RoomMemberRuns>;
}): ReadonlyArray<RoomTimelineEntry> {
  const { room } = input;
  const messages = room.messages.map((message): RoomTimelineMessage => ({
    type: "message",
    key: `message:${message.seq}`,
    at: Date.parse(message.createdAt),
    message,
    recipients:
      message.kind === "request" ? roomRequestRecipients(message, room, input.memberRuns) : [],
  }));
  const deliveries = room.deliveries.map((delivery) => ({
    ...delivery,
    roomId: room.state.roomId,
  }));
  const shown = input.memberRuns.flatMap((member) => {
    const joinedAt = Date.parse(member.joinedAt);
    return member.runs.flatMap((run) => {
      if (run.startedAt === null && run.workStartedAt === undefined) return [];
      const at = runStartedAt(run);
      return at < joinedAt ? [] : [{ member, run, at }];
    });
  });
  const shownRunIds = new Set<RunId>(shown.map(({ run }) => run.id));
  const postsBy = new Map<RunId, Array<RoomTimelineMessage>>();
  const loose: Array<RoomTimelineMessage> = [];
  for (const entry of messages) {
    const runId = entry.message.sourceRunId;
    if (runId === null || !shownRunIds.has(runId)) {
      loose.push(entry);
      continue;
    }
    postsBy.set(runId, [...(postsBy.get(runId) ?? []), entry]);
  }
  const sortedRuns = shown
    .map(({ member, run, at }): RoomTimelineEntry => ({
      type: "run",
      key: `run:${member.threadId}:${run.id}`,
      at,
      threadId: member.threadId,
      handle: member.handle,
      run,
      forRoom: roomRunOwner(member.runs, deliveries, run.id)?.roomId === room.state.roomId,
      posts: postsBy.get(run.id) ?? [],
    }))
    .sort((left, right) => left.at - right.at);
  // Messages keep seq order; each run goes before the first message newer than its start.
  const timeline: Array<RoomTimelineEntry> = [];
  let next = 0;
  for (const message of loose) {
    while (next < sortedRuns.length && sortedRuns[next]!.at < message.at) {
      timeline.push(sortedRuns[next]!);
      next++;
    }
    timeline.push(message);
  }
  timeline.push(...sortedRuns.slice(next));
  return foldSystemLines(timeline);
}

export type RoomMemberStatus =
  | "idle"
  | "working"
  | "working-private"
  | "queued"
  | "needs-approval"
  | "asking"
  | "failed";

/** What the roster shows for a member, from its thread's runtime and the room's deliveries. */
export function roomMemberStatus(input: {
  /** The thread's run status, or "idle"; null when its shell is not loaded. */
  readonly status: OrchestrationV2Run["status"] | "idle" | null;
  readonly activeRunId: RunId | null;
  readonly pendingApproval: boolean;
  readonly pendingQuestion: boolean;
  readonly activeRunForRoom: boolean;
}): RoomMemberStatus {
  if (input.status === null) return "idle";
  if (input.pendingQuestion) return "asking";
  if (input.pendingApproval) return "needs-approval";
  if (input.activeRunId !== null) return input.activeRunForRoom ? "working" : "working-private";
  if (input.status === "queued") return "queued";
  if (input.status === "failed") return "failed";
  return "idle";
}
