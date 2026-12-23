import * as Schema from "effect/Schema";

import { ChatAttachment, PROVIDER_SEND_TURN_MAX_ATTACHMENTS } from "./chatAttachment.ts";
import type { OrchestrationV2Run } from "./orchestrationV2.ts";
import {
  IsoDateTime,
  MessageId,
  NonNegativeInt,
  PositiveInt,
  RunId,
  TaskGroupId,
  ThreadId,
  TrimmedNonEmptyString,
} from "./baseSchemas.ts";
import { ModelSelection } from "./modelSelection.ts";

/** A room is a task group with room chat turned on, so it shares the group's id. */
export const RoomId = TaskGroupId;
export type RoomId = typeof RoomId.Type;

export const RoomMessageId = TrimmedNonEmptyString.pipe(Schema.brand("RoomMessageId"));
export type RoomMessageId = typeof RoomMessageId.Type;
export const RoomDeliveryId = TrimmedNonEmptyString.pipe(Schema.brand("RoomDeliveryId"));
export type RoomDeliveryId = typeof RoomDeliveryId.Type;

/** Stored text per message, checked when it is posted. */
export const ROOM_MESSAGE_MAX_CHARS = 20_000;
/** A message's text on the wire; longer ones arrive `truncated` and load through `room.getMessage`. */
export const ROOM_WIRE_TEXT_MAX_BYTES = 16 * 1024;
/** Messages a subscription opens with, and the most one history page holds. */
export const ROOM_PAGE_MESSAGES = 50;
export const ROOM_DEFAULT_BUDGET_PER_BATCH = 8;
const ROOM_MAX_BUDGET_PER_BATCH = 100;

export const ROOM_HANDLE_PATTERN = /^[a-z0-9][a-z0-9-]{0,23}$/u;
/** Words a mention resolves to on its own, so no member may take them. */
export const ROOM_RESERVED_HANDLES: ReadonlySet<string> = new Set(["all", "user", "system", "you"]);

export const RoomHandle = Schema.String.check(
  Schema.isPattern(ROOM_HANDLE_PATTERN),
  Schema.makeFilter((handle: string) => !ROOM_RESERVED_HANDLES.has(handle), {
    expected: "a handle that is not all, user, system or you",
  }),
);
export type RoomHandle = typeof RoomHandle.Type;

const roomHandleBase = (raw: string) =>
  raw
    .toLowerCase()
    .replace(/[^a-z0-9-]+/gu, "-")
    .replace(/^-+|-+$/gu, "")
    .slice(0, 20) || "member";

/** The model name a member's handle starts from. */
export const roomHandleFor = (input: {
  readonly model: string;
  readonly providerInstanceId: string;
}): string => {
  const text = `${input.model} ${input.providerInstanceId}`.toLowerCase();
  if (/claude|opus|sonnet|haiku|fable/u.test(text)) return "claude";
  if (/gemini/u.test(text)) return "gemini";
  if (/codex|gpt|\bo\d/u.test(text)) return "codex";
  if (/grok/u.test(text)) return "grok";
  if (/cursor/u.test(text)) return "cursor";
  return roomHandleBase(input.providerInstanceId);
};

/** `raw` as a handle, numbered past the ones `taken` holds: `codex`, then `codex-2`. */
export const freeRoomHandle = (raw: string, taken: ReadonlySet<string>): string => {
  const base = roomHandleBase(raw);
  let handle = base;
  for (let suffix = 2; taken.has(handle) || ROOM_RESERVED_HANDLES.has(handle); suffix++) {
    handle = `${base}-${suffix}`;
  }
  return handle;
};

const LEADING_MENTION = /^[\s,，、]*@([A-Za-z0-9][A-Za-z0-9-]*)(?![A-Za-z0-9-])/u;

/**
 * Whom a message asks: the `@handle`s its text starts with, as in `@codex @claude, please…`.
 * Mentions later in the text only refer to members. `bodyStart` is where the rest of the text
 * begins, past the mentions and the separators after them.
 */
export function roomLeadingMentions(text: string): {
  readonly mentions: RoomMentions;
  readonly bodyStart: number;
} {
  const handles: Array<string> = [];
  let offset = 0;
  for (;;) {
    const match = LEADING_MENTION.exec(text.slice(offset));
    if (match === null) break;
    handles.push(match[1]!.toLowerCase());
    offset += match[0].length;
  }
  if (handles.length === 0) return { mentions: [], bodyStart: 0 };
  const separators = /^[\s,，、:：]*/u.exec(text.slice(offset))![0];
  return {
    mentions: handles.includes("all") ? "all" : [...new Set(handles)],
    bodyStart: offset + separators.length,
  };
}

export const RoomStatus = Schema.Literals(["open", "closed"]);
export type RoomStatus = typeof RoomStatus.Type;

/**
 * What a member's post is: `request` wakes the members it mentions and expects their reply;
 * `notify` wakes the members it mentions without expecting one. The user's posts have no kind; they
 * always wake someone.
 */
export const RoomPostKind = Schema.Literals(["notify", "request"]);
export type RoomPostKind = typeof RoomPostKind.Type;
export const RoomMessageKind = Schema.Literals(["notify", "request", "system"]);
export type RoomMessageKind = typeof RoomMessageKind.Type;

export const RoomMentions = Schema.Union([Schema.Literal("all"), Schema.Array(Schema.String)]);
export type RoomMentions = typeof RoomMentions.Type;

export const RoomAuthor = Schema.Union([
  Schema.Struct({ type: Schema.Literal("user") }),
  Schema.Struct({
    type: Schema.Literal("agent"),
    threadId: ThreadId,
    generation: PositiveInt,
    /** The handle and model when it posted, so the message still reads after the thread is gone. */
    handle: Schema.String,
    model: Schema.NullOr(Schema.String),
  }),
  Schema.Struct({ type: Schema.Literal("system") }),
]);
export type RoomAuthor = typeof RoomAuthor.Type;

export const RoomSystemKind = Schema.Literals([
  "member-joined",
  "member-left",
  "paused",
  "resumed",
  "stopped",
  "budget-reached",
  "wake-blocked",
  "closed",
  "reopened",
  "notice-changed",
]);
export type RoomSystemKind = typeof RoomSystemKind.Type;

export const RoomMessage = Schema.Struct({
  id: RoomMessageId,
  roomId: RoomId,
  seq: PositiveInt,
  author: RoomAuthor,
  kind: RoomMessageKind,
  replyTo: Schema.NullOr(PositiveInt),
  mentions: RoomMentions,
  text: Schema.String,
  /** Cut at `ROOM_WIRE_TEXT_MAX_BYTES`; `room.getMessage` returns all of it. */
  truncated: Schema.optional(Schema.Literal(true)),
  /** The member's run that posted it. */
  sourceRunId: Schema.NullOr(RunId),
  /** The user batch whose budget its wakes count against; 0 before the user's first message. */
  batchSeq: Schema.NullOr(NonNegativeInt),
  systemKind: Schema.optional(RoomSystemKind),
  /** Values the client words a system message with; `text` is the English fallback. */
  systemArgs: Schema.optional(Schema.Record(Schema.String, Schema.String)),
  /** Files the user attached; the members it wakes get them with its delivery. */
  attachments: Schema.optional(Schema.Array(ChatAttachment)),
  createdAt: IsoDateTime,
});
export type RoomMessage = typeof RoomMessage.Type;

export const RoomMember = Schema.Struct({
  threadId: ThreadId,
  /** Leaving and joining again starts a new generation; nothing of the old one carries over. */
  generation: PositiveInt,
  /** How messages mention it; it keeps it for the room's life and no other thread gets it. */
  handle: Schema.String,
  /** The name the user gave it; clients name it by its model otherwise. */
  displayName: Schema.NullOr(Schema.String),
  mutedAt: Schema.NullOr(IsoDateTime),
  /** The room's last seq when it joined: what it can read starts after it. */
  joinedSeq: NonNegativeInt,
  /** Messages through this seq have reached its thread. */
  deliveredSeq: NonNegativeInt,
  joinedAt: IsoDateTime,
});
export type RoomMember = typeof RoomMember.Type;

/**
 * `reserved` waits for the member to be idle, `held` waits for budget, `blocked` waits for the
 * user because the sender's modes are below the member's or the member's thread is settled,
 * `delivered` reached a run that started, `released` was cancelled or dropped and gave its
 * budget back.
 */
export const RoomWakeStatus = Schema.Literals([
  "reserved",
  "held",
  "blocked",
  "delivered",
  "released",
]);
export type RoomWakeStatus = typeof RoomWakeStatus.Type;

/** One message waking one member generation. */
export const RoomWake = Schema.Struct({
  seq: PositiveInt,
  threadId: ThreadId,
  generation: PositiveInt,
  status: RoomWakeStatus,
  reason: Schema.NullOr(Schema.String),
  deliveryId: Schema.NullOr(RoomDeliveryId),
  batchSeq: Schema.NullOr(NonNegativeInt),
});
export type RoomWake = typeof RoomWake.Type;

/**
 * `claimed` froze its digest, `sent` is in the member's thread, `consumed` started a run,
 * `finished` saw that run end, `cancelled` never started and handed its wakes back, `dropped`
 * cannot be sent any more. A steer stays `sent` until the run it joined ends, then is `finished`
 * if the member read it and `cancelled` if not.
 */
export const RoomDeliveryStatus = Schema.Literals([
  "claimed",
  "sent",
  "consumed",
  "finished",
  "cancelled",
  "dropped",
]);
export type RoomDeliveryStatus = typeof RoomDeliveryStatus.Type;

/** `start` begins a turn on an idle member; `steer` joins the room turn it is running. */
export const RoomDeliveryMode = Schema.Literals(["start", "steer"]);
export type RoomDeliveryMode = typeof RoomDeliveryMode.Type;

export const RoomDelivery = Schema.Struct({
  id: RoomDeliveryId,
  threadId: ThreadId,
  generation: PositiveInt,
  status: RoomDeliveryStatus,
  mode: RoomDeliveryMode,
  /** For a steer, the run it joins. */
  targetRunId: Schema.NullOr(RunId),
  /** The message it sent into the member's thread; the run that answers it has it as `userMessageId`. */
  messageId: MessageId,
  fromSeq: NonNegativeInt,
  throughSeq: NonNegativeInt,
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
});
export type RoomDelivery = typeof RoomDelivery.Type;

export const RoomPauseReason = Schema.Literals(["user", "budget"]);
export type RoomPauseReason = typeof RoomPauseReason.Type;

export const RoomBatch = Schema.Struct({
  /** The user message that opened it; 0 is the room's opening batch, before any. */
  seq: NonNegativeInt,
  granted: NonNegativeInt,
  used: NonNegativeInt,
});
export type RoomBatch = typeof RoomBatch.Type;

export const RoomState = Schema.Struct({
  roomId: RoomId,
  status: RoomStatus,
  /** Rises with every control change; a control command names the version it saw. */
  version: NonNegativeInt,
  lastSeq: NonNegativeInt,
  pausedAt: Schema.NullOr(IsoDateTime),
  pauseReason: Schema.NullOr(RoomPauseReason),
  budgetPerBatch: PositiveInt,
  batch: Schema.NullOr(RoomBatch),
  /** The user has read the room through this seq, on any device. */
  readSeq: NonNegativeInt,
});
export type RoomState = typeof RoomState.Type;

/** Every thread in the task group gets the whole notice, so it is capped in UTF-8 bytes. */
export const ROOM_NOTICE_MAX_BYTES = 8_000;

const utf8 = /* @__PURE__ */ new TextEncoder();

export const roomNoticeBytes = (text: string): number => utf8.encode(text).byteLength;

/** The notice a user's message seeds when the room has none: its text after the leading mentions. */
export const roomNoticeSeed = (text: string): string => {
  const body = text.slice(roomLeadingMentions(text).bodyStart).trim();
  const bytes = utf8.encode(body);
  if (bytes.byteLength <= ROOM_NOTICE_MAX_BYTES) return body;
  return new TextDecoder()
    .decode(bytes.subarray(0, ROOM_NOTICE_MAX_BYTES))
    .replace(/\uFFFD+$/u, "");
};

/** The room's notice: what every member is told on each delivery, written by the user or a member. */
export const RoomNotice = Schema.Struct({
  text: Schema.String,
  /** Rises with every change, from 0 before the first; an edit names the revision it read. */
  revision: NonNegativeInt,
  updatedAt: Schema.NullOr(IsoDateTime),
});
export type RoomNotice = typeof RoomNotice.Type;

export const RoomSnapshot = Schema.Struct({
  state: RoomState,
  notice: RoomNotice,
  members: Schema.Array(RoomMember),
  /** Open wakes and the wakes of the messages sent. */
  wakes: Schema.Array(RoomWake),
  /** Unfinished deliveries and the ones the wakes sent point at. */
  deliveries: Schema.Array(RoomDelivery),
  messages: Schema.Array(RoomMessage),
  hasEarlier: Schema.Boolean,
});
export type RoomSnapshot = typeof RoomSnapshot.Type;

export const RoomStreamItem = Schema.Union([
  Schema.Struct({ type: Schema.Literal("snapshot"), snapshot: RoomSnapshot }),
  Schema.Struct({ type: Schema.Literal("message"), message: RoomMessage }),
  Schema.Struct({ type: Schema.Literal("state"), state: RoomState }),
  Schema.Struct({ type: Schema.Literal("notice"), notice: RoomNotice }),
  Schema.Struct({ type: Schema.Literal("members"), members: Schema.Array(RoomMember) }),
  /** Upserts, keyed by seq, thread, and generation. */
  Schema.Struct({ type: Schema.Literal("wakes"), wakes: Schema.Array(RoomWake) }),
  /** Upserts, keyed by id. */
  Schema.Struct({ type: Schema.Literal("deliveries"), deliveries: Schema.Array(RoomDelivery) }),
]);
export type RoomStreamItem = typeof RoomStreamItem.Type;

export const RoomIdInput = Schema.Struct({ roomId: RoomId });
export type RoomIdInput = typeof RoomIdInput.Type;

export const RoomSubscribeInput = Schema.Struct({
  roomId: RoomId,
  /** The last seq the client holds; omitted or too old opens with the latest page. */
  afterSeq: Schema.optionalKey(NonNegativeInt),
});
export type RoomSubscribeInput = typeof RoomSubscribeInput.Type;

export const RoomHistoryInput = Schema.Struct({
  roomId: RoomId,
  beforeSeq: PositiveInt,
  limit: Schema.optionalKey(PositiveInt),
});
export type RoomHistoryInput = typeof RoomHistoryInput.Type;

export const RoomHistoryResult = Schema.Struct({
  messages: Schema.Array(RoomMessage),
  wakes: Schema.Array(RoomWake),
  deliveries: Schema.Array(RoomDelivery),
  hasEarlier: Schema.Boolean,
});
export type RoomHistoryResult = typeof RoomHistoryResult.Type;

export const RoomGetMessageInput = Schema.Struct({ roomId: RoomId, seq: PositiveInt });
export type RoomGetMessageInput = typeof RoomGetMessageInput.Type;

export const ROOM_MAX_INVITES = 4;

/** A model the user's message brings in: it joins as a new member thread, then the message wakes it. */
export const RoomInvite = Schema.Struct({
  /** Chosen by the client, so a retry creates the thread once. */
  threadId: ThreadId,
  modelSelection: ModelSelection,
  /** The handle the message mentions it by. It joins under another if someone took this one first. */
  handle: RoomHandle,
  title: TrimmedNonEmptyString,
});
export type RoomInvite = typeof RoomInvite.Type;

export const RoomMarkReadInput = Schema.Struct({ roomId: RoomId, throughSeq: NonNegativeInt });
export type RoomMarkReadInput = typeof RoomMarkReadInput.Type;

export const RoomPostInput = Schema.Struct({
  roomId: RoomId,
  /** Chosen by the client, so a retry posts once and a changed retry is refused. */
  messageId: RoomMessageId,
  /**
   * Asks the members whose `@handle`s it starts with. With none, it asks the author of the member
   * message it replies to, else every unmuted member.
   */
  text: TrimmedNonEmptyString,
  replyTo: Schema.optionalKey(PositiveInt),
  /**
   * New members, working where the room's first member works. The text starts with their handles
   * and asks them; one that joins under another handle is renamed in the text.
   */
  invites: Schema.optionalKey(Schema.Array(RoomInvite).check(Schema.isMaxLength(ROOM_MAX_INVITES))),
  /** Uploaded with `attachments.createUploadUrl`; the room keeps its own copy. */
  attachments: Schema.optionalKey(
    Schema.Array(ChatAttachment).check(Schema.isMaxLength(PROVIDER_SEND_TURN_MAX_ATTACHMENTS)),
  ),
});
export type RoomPostInput = typeof RoomPostInput.Type;

export const RoomPostResult = Schema.Struct({ message: RoomMessage });
export type RoomPostResult = typeof RoomPostResult.Type;

export const RoomControlAction = Schema.Union([
  Schema.Struct({ type: Schema.Literal("pause") }),
  /** Clears a pause; after a budget pause it also grants the batch another budget. */
  Schema.Struct({ type: Schema.Literal("resume") }),
  /** Pauses and stops the members' runs that work for this room. */
  Schema.Struct({ type: Schema.Literal("stop") }),
  Schema.Struct({
    type: Schema.Literal("set-budget"),
    budgetPerBatch: PositiveInt.check(Schema.isLessThanOrEqualTo(ROOM_MAX_BUDGET_PER_BATCH)),
  }),
]);
export type RoomControlAction = typeof RoomControlAction.Type;

export const RoomControlInput = Schema.Struct({
  roomId: RoomId,
  /** A retry with the same id after it applied answers with the current state. */
  operationId: TrimmedNonEmptyString,
  expectedVersion: NonNegativeInt,
  action: RoomControlAction,
});
export type RoomControlInput = typeof RoomControlInput.Type;

export const ROOM_DISPLAY_NAME_MAX_CHARS = 40;

export const RoomMemberAction = Schema.Union([
  /** Names the member in clients; null goes back to its model's name. Its handle never changes. */
  Schema.Struct({
    type: Schema.Literal("rename"),
    displayName: Schema.NullOr(
      TrimmedNonEmptyString.check(Schema.isMaxLength(ROOM_DISPLAY_NAME_MAX_CHARS)),
    ),
  }),
  Schema.Struct({ type: Schema.Literal("mute") }),
  Schema.Struct({ type: Schema.Literal("unmute") }),
  /** Delivers a wake the sender's modes could not, with the user's authority. */
  Schema.Struct({ type: Schema.Literal("wake-blocked"), seq: PositiveInt }),
  /** Wakes the member again for a request its run ended without answering. */
  Schema.Struct({ type: Schema.Literal("wake-again"), seq: PositiveInt }),
]);
export type RoomMemberAction = typeof RoomMemberAction.Type;

export const RoomUpdateMemberInput = Schema.Struct({
  roomId: RoomId,
  threadId: ThreadId,
  action: RoomMemberAction,
});
export type RoomUpdateMemberInput = typeof RoomUpdateMemberInput.Type;

export const RoomSetNoticeInput = Schema.Struct({
  roomId: RoomId,
  /**
   * Replaces the whole notice; empty clears it. A string never has more UTF-16 units than UTF-8
   * bytes, so this bounds the wire and the server checks the bytes.
   */
  text: Schema.String.check(Schema.isMaxLength(ROOM_NOTICE_MAX_BYTES)),
  /** The revision the edit started from; a newer one refuses it, so no change is lost. */
  expectedRevision: NonNegativeInt,
});
export type RoomSetNoticeInput = typeof RoomSetNoticeInput.Type;

export const RoomActionResult = Schema.Struct({ ok: Schema.Literal(true) });

export const RoomErrorReason = Schema.Literals([
  "not-found",
  "closed",
  "disabled",
  "invalid",
  "conflict",
  "stale",
  "not-member",
  "unavailable",
]);
export type RoomErrorReason = typeof RoomErrorReason.Type;

export class RoomError extends Schema.TaggedError<RoomError>()("RoomError", {
  roomId: RoomId,
  reason: RoomErrorReason,
  /** For `invalid`: one of a few fixed sentences saying what to change. */
  problem: Schema.optional(Schema.String),
  cause: Schema.optional(Schema.Defect()),
}) {
  override get message(): string {
    switch (this.reason) {
      case "not-found":
        return "The notice board is not on for this task group.";
      case "closed":
        return "This task group's notice board is closed.";
      case "disabled":
        return "The notice board is off on this server. Turn it on in Settings → Threads.";
      case "invalid":
        return this.problem ?? "The room request is invalid.";
      case "conflict":
        return "A message with this id was already posted with different content.";
      case "stale":
        return "The notice board changed since this view loaded. Try again.";
      case "not-member":
        return "That thread is not a member of this room.";
      case "unavailable":
        return "Room operation failed.";
    }
  }
}

export const isRoomError = Schema.is(RoomError);

const ROOM_DELIVERY_MESSAGE_PREFIX = "message:room:";

/** The message a delivery sends into a member's thread. */
export const roomDeliveryMessageId = (deliveryId: RoomDeliveryId): MessageId =>
  MessageId.make(`${ROOM_DELIVERY_MESSAGE_PREFIX}${deliveryId}`);

const isRoomDeliveryMessageId = (messageId: string): boolean =>
  messageId.startsWith(ROOM_DELIVERY_MESSAGE_PREFIX);

export const roomDeliveryIdOfMessage = (messageId: string): RoomDeliveryId | null =>
  isRoomDeliveryMessageId(messageId)
    ? RoomDeliveryId.make(messageId.slice(ROOM_DELIVERY_MESSAGE_PREFIX.length))
    : null;

export interface RunOwnerDelivery {
  readonly id: RoomDeliveryId;
  readonly roomId: RoomId;
  readonly threadId: ThreadId;
  readonly generation: number;
  readonly messageId: MessageId;
}

export interface RoomRunOwner {
  readonly roomId: RoomId;
  readonly threadId: ThreadId;
  readonly generation: number;
  readonly deliveryId: RoomDeliveryId;
}

type OwnedRun = Pick<
  OrchestrationV2Run,
  "id" | "userMessageId" | "restartContinuationOfRunId" | "usageLimitContinuationOfRunId"
>;

/**
 * The room and member generation a run works for: the run a delivery's message started, or an
 * automatic continuation of one (a restart or a usage-limit resume). A manual continuation or a
 * delegated task's wake is someone else's turn, so it belongs to no room.
 */
export function roomRunOwner(
  runs: ReadonlyArray<OwnedRun>,
  deliveries: ReadonlyArray<RunOwnerDelivery>,
  runId: RunId,
): RoomRunOwner | null {
  const byId = new Map(runs.map((run) => [run.id, run] as const));
  const byMessage = new Map(deliveries.map((delivery) => [delivery.messageId, delivery] as const));
  let run = byId.get(runId);
  for (let hops = 0; run !== undefined && hops <= runs.length; hops++) {
    const delivery = byMessage.get(run.userMessageId);
    if (delivery !== undefined) {
      return {
        roomId: delivery.roomId,
        threadId: delivery.threadId,
        generation: delivery.generation,
        deliveryId: delivery.id,
      };
    }
    const previous = run.restartContinuationOfRunId ?? run.usageLimitContinuationOfRunId;
    run = previous === undefined ? undefined : byId.get(previous);
  }
  return null;
}
