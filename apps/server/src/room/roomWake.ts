import type {
  RoomMentions,
  RoomMessageKind,
  RoomPostKind,
  RoomWakeStatus,
  ThreadId,
} from "@t3tools/contracts";

export interface WakeMember {
  readonly threadId: ThreadId;
  readonly generation: number;
  readonly handle: string;
  readonly muted: boolean;
  /** Its thread is settled: broadcasts and notifies pass it by, and members' requests wait. */
  readonly settled: boolean;
}

export type WakeAuthor =
  | { readonly type: "user" }
  | { readonly type: "agent"; readonly threadId: ThreadId };

export interface WakeReplyTarget {
  readonly seq: number;
  readonly kind: RoomMessageKind;
  /** The thread that posted it, when a member did. */
  readonly authorThreadId: ThreadId | null;
  readonly batchSeq: number | null;
}

export interface WakePost {
  readonly author: WakeAuthor;
  /** A member's choice; the user's posts always wake someone, so theirs is ignored. */
  readonly kind: RoomPostKind;
  readonly mentions: RoomMentions;
  readonly replyTo: WakeReplyTarget | null;
}

export type WakeRecipientsResult =
  | { readonly type: "ok"; readonly recipients: ReadonlyArray<WakeMember> }
  | { readonly type: "invalid"; readonly problem: string };

const authorThreadId = (author: WakeAuthor) => (author.type === "agent" ? author.threadId : null);

/**
 * Who a post wakes. A member's request or notify wakes whom it mentions, and its reply to a request
 * wakes the asker; a notify that mentions no one wakes no one else. The user's post wakes whom it
 * mentions, else the member it replies to, else every member. A broadcast passes muted and settled
 * members by, and a member's notify passes settled ones by. `mentions` are the handles the text
 * starts with; later ones in the text never count.
 */
export function wakeRecipients(
  post: WakePost,
  members: ReadonlyArray<WakeMember>,
): WakeRecipientsResult {
  const self = authorThreadId(post.author);
  const others = members.filter((member) => member.threadId !== self);
  const named = post.mentions === "all" ? [] : [...new Set(post.mentions)];
  const unknown = named.filter(
    (handle) => !members.some((member) => member.handle === handle) && handle !== "user",
  );
  if (unknown.length > 0) {
    const known = others.map((member) => `@${member.handle}`).join(", ") || "none";
    return {
      type: "invalid",
      problem: `No member has the handle ${unknown.map((handle) => `@${handle}`).join(", ")}. Members: ${known}.`,
    };
  }
  if (post.replyTo !== null && post.author.type === "agent" && post.replyTo.kind !== "request") {
    return {
      type: "invalid",
      problem: `#${post.replyTo.seq} is not a request. Use replyTo only to answer a request.`,
    };
  }
  const mentionsSomeone = post.mentions === "all" || named.some((handle) => handle !== "user");
  if (
    post.author.type === "agent" &&
    post.kind === "request" &&
    !mentionsSomeone &&
    post.replyTo === null
  ) {
    return {
      type: "invalid",
      problem:
        "A request asks someone: start its text with the @handles of the members it asks, or answer a request with replyTo.",
    };
  }

  const fromUser = post.author.type === "user";
  const { replyTo } = post;
  // The user answering a member asks that member, whatever kind of message it answers.
  const requester =
    replyTo !== null && (fromUser || replyTo.kind === "request")
      ? others.find((member) => member.threadId === replyTo.authorThreadId)
      : undefined;
  const recipients = new Map<ThreadId, WakeMember>();
  const broadcast =
    post.mentions === "all" || (fromUser && !mentionsSomeone && requester === undefined);
  // A notify asks nothing, so a settled member is not held for the user to wake.
  const notifies = !fromUser && post.kind === "notify";
  for (const member of others) {
    const wanted = broadcast
      ? !member.muted && !member.settled
      : named.includes(member.handle) && !(notifies && member.settled);
    if (wanted) recipients.set(member.threadId, member);
  }
  if (requester !== undefined) recipients.set(requester.threadId, requester);
  return { type: "ok", recipients: [...recipients.values()] };
}

export interface BudgetBatch {
  readonly granted: number;
  readonly used: number;
}

/**
 * A member's post spends one unit of its batch per member it wakes; past the batch's grant the
 * wake is held until the user continues. The user's own posts spend nothing.
 */
export function assignWakeBudget(
  authorType: WakeAuthor["type"],
  recipientCount: number,
  batch: BudgetBatch,
): {
  readonly statuses: ReadonlyArray<Extract<RoomWakeStatus, "reserved" | "held">>;
  readonly used: number;
} {
  const statuses: Array<"reserved" | "held"> = [];
  let used = batch.used;
  for (let index = 0; index < recipientCount; index++) {
    if (authorType === "user") {
      statuses.push("reserved");
    } else if (used < batch.granted) {
      statuses.push("reserved");
      used++;
    } else {
      statuses.push("held");
    }
  }
  return { statuses, used };
}

/** The batch a member's post spends: its request's for a reply, else the room's latest. */
export function postBatchSeq(
  post: Pick<WakePost, "author" | "replyTo">,
  latestBatchSeq: number,
): number {
  if (
    post.author.type === "agent" &&
    post.replyTo?.kind === "request" &&
    post.replyTo.batchSeq !== null
  ) {
    return post.replyTo.batchSeq;
  }
  return latestBatchSeq;
}
