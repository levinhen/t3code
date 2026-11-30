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
  readonly kind: RoomPostKind;
  readonly mentions: RoomMentions;
  readonly replyTo: WakeReplyTarget | null;
}

export type WakeRecipientsResult =
  | { readonly type: "ok"; readonly recipients: ReadonlyArray<WakeMember> }
  | { readonly type: "invalid"; readonly problem: string };

const authorThreadId = (author: WakeAuthor) => (author.type === "agent" ? author.threadId : null);

/**
 * Who a post wakes. A request wakes the members it mentions; `all`, and a user's request that
 * mentions no one, wake every unmuted member but the author. A reply to a request also wakes the
 * request's author once. A notify wakes no one else. Mentions in the text never count.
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
      problem: "A request needs mentions or replyTo, so someone is asked to answer it.",
    };
  }

  const recipients = new Map<ThreadId, WakeMember>();
  if (post.kind === "request") {
    const broadcast = post.mentions === "all" || (post.author.type === "user" && !mentionsSomeone);
    if (broadcast) {
      for (const member of others) if (!member.muted) recipients.set(member.threadId, member);
    } else {
      for (const member of others) {
        if (named.includes(member.handle)) recipients.set(member.threadId, member);
      }
    }
  }
  const requester = post.replyTo?.kind === "request" ? post.replyTo.authorThreadId : null;
  if (requester !== null && requester !== self) {
    const member = members.find((candidate) => candidate.threadId === requester);
    if (member !== undefined) recipients.set(member.threadId, member);
  }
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
