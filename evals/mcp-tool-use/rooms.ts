/**
 * Room cases: the thread is a member of a T3 room. Its turn starts from the delivery T3 would send,
 * built by T3's own digest code from the case's messages, and room_post / room_read answer from
 * those messages.
 */
import {
  type RoomMessage,
  RoomMessageId,
  ROOM_MESSAGE_MAX_CHARS,
  TaskGroupId,
  ThreadId,
} from "@t3tools/contracts";
import { type RoomWakeOutcome, roomPostedLine } from "@t3tools/provider-core/server/roomDelivery";
import * as Schema from "effect/Schema";

import { buildRoomDigest, roomMessageLine } from "../../apps/server/src/room/roomDigest.ts";

const messageFields = {
  seq: Schema.Number,
  mentions: Schema.optional(Schema.Union([Schema.Literal("all"), Schema.Array(Schema.String)])),
  replyTo: Schema.optional(Schema.Number),
  text: Schema.String,
};
/** The user's messages have no kind, as in T3: they always wake someone and are stored as requests. */
const RoomCaseMessage = Schema.Union([
  Schema.Struct({ ...messageFields, from: Schema.Literal("user") }),
  Schema.Struct({
    ...messageFields,
    /** A member's handle. */
    from: Schema.String,
    kind: Schema.Literals(["notify", "request"]),
  }),
]);
type RoomCaseMessage = typeof RoomCaseMessage.Type;

const kindOf = (message: RoomCaseMessage) => ("kind" in message ? message.kind : "request");

export const RoomCaseSetup = Schema.Struct({
  title: Schema.String,
  /** This thread's handle. */
  you: Schema.String,
  members: Schema.Array(
    Schema.Struct({
      handle: Schema.String,
      model: Schema.String,
      workspace: Schema.String,
      writer: Schema.Boolean,
    }),
  ),
  messages: Schema.Array(RoomCaseMessage),
  /**
   * The seqs this turn's delivery wakes the member for. Without it the turn is a private one the
   * user typed in the member's own thread, and `prompt` is what they typed.
   */
  triggers: Schema.optional(Schema.Array(Schema.Number)),
  /** Messages through this seq reached the member before. */
  deliveredSeq: Schema.optional(Schema.Number),
  /** The delivery sends the rules again: the member's first one, or after a compaction. */
  reprime: Schema.optional(Schema.Boolean),
  /** Unread messages the digest folds into a room_read pointer, as when there are too many. */
  notLoaded: Schema.optional(Schema.Struct({ from: Schema.Number, through: Schema.Number })),
});
export type RoomCaseSetup = typeof RoomCaseSetup.Type;

const roomId = TaskGroupId.make("room:eval");
const threadOf = (handle: string) => ThreadId.make(`thread:${handle}`);

const toMessage = (message: RoomCaseMessage): RoomMessage => ({
  id: RoomMessageId.make(`room:eval:${message.seq}`),
  roomId,
  seq: message.seq,
  author:
    message.from === "user"
      ? { type: "user" }
      : {
          type: "agent",
          threadId: threadOf(message.from),
          generation: 1,
          handle: message.from,
          model: null,
        },
  kind: kindOf(message),
  replyTo: message.replyTo ?? null,
  mentions: message.mentions ?? [],
  text: message.text,
  sourceRunId: null,
  batchSeq: 1,
  createdAt: "2026-11-30T00:00:00.000Z",
});

/** The message T3 sends the member for this turn, or undefined for a private turn. */
export const roomDeliveryPrompt = (room: RoomCaseSetup): string | undefined => {
  if (room.triggers === undefined) return undefined;
  const messages = room.messages.map(toMessage);
  const notLoaded = room.notLoaded;
  const visible =
    notLoaded === undefined
      ? messages
      : messages.filter(
          (message) => message.seq < notLoaded.from || message.seq > notLoaded.through,
        );
  const goal = messages.find((message) => message.author.type === "user");
  return buildRoomDigest({
    roomTitle: room.title,
    you: { threadId: threadOf(room.you), handle: room.you },
    roster: room.members.map((member) => ({
      threadId: threadOf(member.handle),
      handle: member.handle,
      model: member.model,
      workspace: member.workspace,
      sharesCheckoutWith: [],
      writer: member.writer,
    })),
    goal: goal ?? null,
    triggers: messages.filter((message) => room.triggers?.includes(message.seq)),
    visible,
    deliveredSeq: room.deliveredSeq ?? 0,
    reprime: room.reprime ?? true,
    notLoaded: notLoaded ?? null,
  });
};

const nextSeq = (room: RoomCaseSetup, posted: number) =>
  Math.max(0, ...room.messages.map((message) => message.seq)) + posted + 1;

/** What T3's room_post and room_read return for the case's room, or undefined for other tools. */
export const roomResult = (
  room: RoomCaseSetup,
  name: string,
  input: Readonly<Record<string, unknown>>,
  posted: number,
): Readonly<Record<string, unknown>> | undefined => {
  const you = threadOf(room.you);
  if (name === "room_post") {
    const others = room.members.filter((member) => member.handle !== room.you);
    const mentions = input.mentions;
    const named =
      input.kind !== "request"
        ? []
        : mentions === "all"
          ? others.map((member) => member.handle)
          : Array.isArray(mentions)
            ? mentions.map((handle) => String(handle).replace(/^@/u, ""))
            : [];
    const request = room.messages.find((message) => message.seq === input.replyTo);
    const asker =
      request !== undefined && kindOf(request) === "request" && request.from !== "user"
        ? [request.from]
        : [];
    const woken = [...new Set([...named, ...asker])]
      .filter((handle) => handle !== room.you)
      .map((handle) => ({ handle, outcome: "queued" as RoomWakeOutcome }));
    const seq = nextSeq(room, posted);
    return { seq, woken, message: roomPostedLine(seq, woken) };
  }
  if (name === "room_read") {
    const messages = room.messages.map(toMessage).toReversed();
    const seq = typeof input.seq === "number" ? input.seq : undefined;
    const beforeSeq = typeof input.beforeSeq === "number" ? input.beforeSeq : Infinity;
    const limit = typeof input.limit === "number" ? input.limit : 20;
    const page =
      seq !== undefined
        ? messages.filter((message) => message.seq === seq)
        : messages.filter((message) => message.seq < beforeSeq).slice(0, limit);
    return {
      room: room.title,
      you: `@${room.you}`,
      messages: page.map((message) =>
        roomMessageLine(message, you, seq === undefined ? 2_000 : ROOM_MESSAGE_MAX_CHARS),
      ),
      earlierBeforeSeq: null,
    };
  }
  return undefined;
};
