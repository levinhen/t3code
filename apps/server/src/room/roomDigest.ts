import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import type { RoomMessage, RoomNotice } from "@t3tools/contracts/room";
import {
  ROOM_ONLY_POST_REACHES,
  ROOM_RULES,
  escapeRoomText,
  roomNoticeLine,
  roomAnswerRequestLine,
  roomNotShownLine,
  roomRepliesLine,
  roomTruncatedSuffix,
} from "@t3tools/provider-core/server/roomDelivery";

export const DIGEST_MAX_CHARS = 24_000;
const HEADER_MAX_CHARS = 2_000;
const TASK_MAX_CHARS = 60;
const TRIGGER_MAX_CHARS = 4_000;
const CHAIN_MAX_CHARS = 2_000;
const REST_MAX_CHARS = 2_000;
const CHAIN_DEPTH = 3;

export interface RosterEntry {
  readonly threadId: ThreadId;
  readonly handle: string;
  /** The name the user gave it, if any. */
  readonly displayName: string | null;
  readonly model: string | null;
  /** Its thread's title, which says what it works on. */
  readonly task?: string;
  /** Where it works, such as "worktree feat/auth-ui" or "project checkout". */
  readonly workspace: string;
  readonly sharesYourCheckout?: boolean;
  readonly writer: boolean;
}

export interface DigestInput {
  readonly roomTitle: string;
  readonly family?: boolean;
  readonly you: { readonly threadId: ThreadId; readonly handle: string };
  readonly roster: ReadonlyArray<RosterEntry>;
  readonly notice: Pick<RoomNotice, "text" | "revision">;
  /** The requests and replies this delivery wakes the member for. */
  readonly triggers: ReadonlyArray<RoomMessage>;
  /** What the member may read, in seq order: from when it joined through this delivery. */
  readonly visible: ReadonlyArray<RoomMessage>;
  readonly deliveredSeq: number;
  /** The member's conversation may not hold the rules or earlier messages any more. */
  readonly reprime: boolean;
  /** Unread messages older than `visible` that were not loaded; they fold into one pointer. */
  readonly notLoaded?: { readonly from: number; readonly through: number } | null;
}

const clip = (text: string, max: number, seq: number) =>
  text.length <= max ? text : `${text.slice(0, max)}${roomTruncatedSuffix(seq)}`;

function authorLabel(message: RoomMessage, you: ThreadId): string {
  switch (message.author.type) {
    case "user":
      return "user";
    case "system":
      return "system";
    case "agent":
      return message.author.threadId === you
        ? `@${message.author.handle} (you)`
        : `@${message.author.handle}`;
  }
}

const audienceOf = (mentions: RoomMessage["mentions"]) =>
  mentions === "all" ? "all" : mentions.map((handle) => `@${handle}`).join(", ");

// The user's messages are not requests to members: a member answers them in its final message.
function tagOf(message: RoomMessage): string {
  const parts: Array<string> = [];
  if (message.author.type === "user") {
    if (message.mentions === "all" || message.mentions.length > 0) {
      parts.push(`to ${audienceOf(message.mentions)}`);
    } else if (message.replyTo === null) {
      parts.push("to all");
    }
  } else {
    const to = message.mentions.length === 0 ? null : audienceOf(message.mentions);
    parts.push(to === null ? message.kind : `${message.kind} → ${to}`);
  }
  if (message.replyTo !== null) parts.push(`reply to #${message.replyTo}`);
  return `[${parts.join(", ")}]`;
}

/** One message as a member reads it: `#41 @claude [request → @codex]: text`. */
export function roomMessageLine(message: RoomMessage, you: ThreadId, maxChars: number): string {
  return digestLine(message, you, maxChars);
}

function digestLine(message: RoomMessage, you: ThreadId, maxChars: number): string {
  const tag = message.kind === "system" ? "" : ` ${tagOf(message)}`;
  return `#${message.seq} ${authorLabel(message, you)}${tag}: ${escapeRoomText(clip(message.text, maxChars, message.seq))}`;
}

function pointerLine(message: RoomMessage, you: ThreadId): string {
  return `#${message.seq} ${authorLabel(message, you)} ${tagOf(message)}: (long; room_read seq:${message.seq})`;
}

/** One member as others see it: `@codex "Docs" (task "Session expiry docs", gpt-6, writer)`. */
export function rosterLine(entry: RosterEntry): string {
  const chars = Array.from(entry.task?.trim() ?? "");
  const task =
    chars.length === 0
      ? null
      : `task "${escapeRoomText(chars.length > TASK_MAX_CHARS ? `${chars.slice(0, TASK_MAX_CHARS).join("")}…` : chars.join(""))}"`;
  const traits = [
    task,
    entry.model,
    entry.sharesYourCheckout ? "shares your checkout" : entry.workspace,
    entry.writer ? "writer" : "read-only",
  ].filter((trait): trait is string => trait !== null && trait.length > 0);
  const name = entry.displayName === null ? "" : ` "${escapeRoomText(entry.displayName)}"`;
  return `@${entry.handle}${name} (${traits.join(", ")})`;
}

function isReplyToYou(trigger: RoomMessage, input: DigestInput, bySeq: Map<number, RoomMessage>) {
  if (trigger.replyTo === null) return null;
  const request = bySeq.get(trigger.replyTo);
  return request !== undefined &&
    request.kind === "request" &&
    request.author.type === "agent" &&
    request.author.threadId === input.you.threadId
    ? request.seq
    : null;
}

/** A member's request that asks you, which you answer with room_post. */
function asksYou(trigger: RoomMessage, input: DigestInput) {
  return (
    trigger.author.type === "agent" &&
    trigger.kind === "request" &&
    (trigger.mentions === "all" || trigger.mentions.includes(input.you.handle))
  );
}

function wokenBy(input: DigestInput, bySeq: Map<number, RoomMessage>): string {
  const parts = input.triggers.map((trigger) => {
    if (trigger.author.type !== "agent") return `the user's message #${trigger.seq}`;
    const who = `@${trigger.author.handle}'s`;
    const repliesTo = isReplyToYou(trigger, input, bySeq);
    if (repliesTo !== null && !asksYou(trigger, input)) {
      return `${who} reply #${trigger.seq} to your request #${repliesTo}`;
    }
    return trigger.kind === "notify"
      ? `${who} notify #${trigger.seq}, which needs no reply`
      : `${who} request #${trigger.seq}`;
  });
  return parts.length === 0 ? "" : ` Woken by ${parts.join(" and ")}.`;
}

/**
 * The message a delivery sends: a header naming the room, the member and the roster, the room's
 * notice, then what the member has not seen, with whatever woke it in full and the rest packed
 * newest first; anything left out folds into a `room_read` pointer.
 */
export function buildRoomDigest(input: DigestInput): string {
  const you = input.you.threadId;
  const bySeq = new Map(input.visible.map((message) => [message.seq, message] as const));
  for (const trigger of input.triggers) bySeq.set(trigger.seq, trigger);

  const others = input.roster.filter((entry) => entry.threadId !== you);
  const header = clip(
    `[T3 Code room "${escapeRoomText(input.roomTitle)}". You are @${input.you.handle}.${wokenBy(input, bySeq)}\n Members: ${[...others.map(rosterLine), "user"].join(", ")}.]`,
    HEADER_MAX_CHARS,
    0,
  ).replace(roomTruncatedSuffix(0), " …]");

  const notice =
    input.notice.text.length === 0
      ? null
      : roomNoticeLine(input.notice.revision, escapeRoomText(input.notice.text));

  const requestSeqs = input.triggers
    .filter((trigger) => asksYou(trigger, input))
    .map((trigger) => trigger.seq);
  const replies = input.triggers.flatMap((trigger) => {
    const request = isReplyToYou(trigger, input, bySeq);
    return request === null || asksYou(trigger, input) ? [] : [{ seq: trigger.seq, request }];
  });
  const footer = [
    ...(requestSeqs.length > 0 ? [roomAnswerRequestLine(requestSeqs)] : []),
    ...(replies.length > 0 ? [roomRepliesLine(replies)] : []),
    ROOM_ONLY_POST_REACHES,
  ].join(" ");

  const candidates = input.visible.filter(
    (message) =>
      message.kind !== "system" &&
      (input.reprime || message.seq > input.deliveredSeq) &&
      (input.reprime || message.author.type !== "agent" || message.author.threadId !== you),
  );
  const candidateSeqs = new Set(candidates.map((message) => message.seq));

  const heading = input.reprime
    ? "Room messages since you joined:"
    : "Unread since your last turn:";
  const lines = new Map<number, string>();
  const scopeRule =
    input.family === true
      ? 'This is a private thread family, not the task group room. Pass scope:"family" to room_post and room_read, including replies. @main is the main thread. The user sees final replies in each thread; do not notify other members unless they need to act.'
      : "";
  const rules =
    input.family === true
      ? ROOM_RULES.split("\n")
          .filter(
            (line) =>
              !line.includes("room_set_notice") && !line.includes("the new thread joins this room"),
          )
          .join("\n")
      : ROOM_RULES;
  const fixed = [header, scopeRule, input.reprime ? rules : "", notice ?? "", footer, heading];
  let used = fixed.reduce((total, part) => total + part.length + 2, 0);
  const fits = (line: string) => used + line.length + 1 <= DIGEST_MAX_CHARS;
  const take = (seq: number, line: string) => {
    lines.set(seq, line);
    used += line.length + 1;
  };

  // Triggers first, oldest dropping to a pointer when even they don't fit.
  const triggers = input.triggers.toSorted((left, right) => right.seq - left.seq);
  for (const trigger of triggers) {
    const line = digestLine(trigger, you, TRIGGER_MAX_CHARS);
    take(trigger.seq, fits(line) ? line : pointerLine(trigger, you));
  }
  for (const trigger of triggers) {
    let next = trigger.replyTo;
    for (let depth = 0; depth < CHAIN_DEPTH && next !== null; depth++) {
      const message = bySeq.get(next);
      if (message === undefined) break;
      if (!lines.has(message.seq) && candidateSeqs.has(message.seq)) {
        const line = digestLine(message, you, CHAIN_MAX_CHARS);
        if (fits(line)) take(message.seq, line);
      }
      next = message.replyTo;
    }
  }
  for (const message of candidates.toReversed()) {
    if (lines.has(message.seq)) continue;
    const line = digestLine(message, you, REST_MAX_CHARS);
    if (!fits(line)) break;
    take(message.seq, line);
  }

  const body: Array<string> = [];
  if (input.notLoaded != null && input.notLoaded.through >= input.notLoaded.from) {
    const { from, through } = input.notLoaded;
    body.push(roomNotShownLine(from, through, through - from + 1));
  }
  let skipped: Array<number> = [];
  const flush = () => {
    if (skipped.length === 0) return;
    body.push(roomNotShownLine(skipped[0]!, skipped.at(-1)!, skipped.length));
    skipped = [];
  };
  const shown = [...new Set([...candidates.map((message) => message.seq), ...lines.keys()])].sort(
    (left, right) => left - right,
  );
  for (const seq of shown) {
    const line = lines.get(seq);
    if (line === undefined) {
      skipped.push(seq);
      continue;
    }
    flush();
    body.push(line);
  }
  flush();

  return [
    header,
    ...(scopeRule === "" ? [] : [scopeRule]),
    ...(input.reprime ? [rules] : []),
    ...(notice === null ? [] : [notice]),
    ...(body.length === 0 ? [] : [`${heading}\n${body.join("\n")}`]),
    footer,
  ].join("\n\n");
}
