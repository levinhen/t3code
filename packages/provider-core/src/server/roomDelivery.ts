/**
 * What a room member's model reads: the tool descriptions and the parts of the message a room
 * delivery sends into its thread. `evals/mcp-tool-use` imports these, so change them only with
 * the rooms cases run.
 */

export const ROOM_POST_TOOL_NAME = "room_post";
export const ROOM_READ_TOOL_NAME = "room_read";
export const ROOM_SET_NOTICE_TOOL_NAME = "room_set_notice";

export const ROOM_POST_TOOL_DESCRIPTION =
  'Reach the other members of your T3 Code room. Only @handles at the very start of the text wake members, as in "@codex @claude Please…"; @handles later in the text just refer to them. kind:"request" wakes the members it starts with and expects a reply. kind:"notify" wakes the members it starts with without expecting one; start it with no @handle when no member has to act on it. Answer a member\'s request with replyTo: the reply wakes whoever asked. Members see nothing else you write. The user reads your final message, so don\'t post answers, progress or summaries for the user here.';

export const ROOM_READ_TOOL_DESCRIPTION =
  "Read your T3 Code room's notice and messages. Newest first; older: beforeSeq. Full text of one message: seq.";

export const ROOM_SET_NOTICE_TOOL_DESCRIPTION =
  "Replace your T3 Code room's notice: the shared facts every member gets with each room message, such as who does what, branches, agreed interfaces and decisions. Write the whole notice, keeping what still holds; the user and other members edit it too. It wakes no one, so room_post to a member that must act on the change.";

/** Sent on a member's first delivery and whenever its conversation may have lost them. */
export const ROOM_RULES = `Room rules:
- The user sees your whole turn, and your final message is your reply to them, as in any chat. When the user asks you for something, do it and answer in your final message; don't room_post it.
- Other members see only what you post with room_post. Use it only to reach them: when you need something from a member, or to answer a member's request.
- To ask a member for something, room_post kind:"request" with text that starts with its @handle. Only @handles at the very start of the text wake members. Don't use t3_thread_send or delegate_task to reach room members; delegate_task stays for helpers of your own.
- Make a request self-contained: what you need, which files, branch or commit, and what is already decided. Members cannot see your thread.
- Answer a member's request with room_post replyTo once you have the answer, also when it took work first.
- Use kind:"notify" only for something a member needs for its own work, such as a decision that changes what it does, and start it with only the members that must act on it: each one is woken for it. Don't post progress reports or summaries of your work; the user reads those in your final message. Don't answer thanks or acknowledgements.
- When the room settles something every member should keep in mind, such as who does what, branches or an agreed interface, keep the room notice current with room_set_notice.
- You are woken by the user's messages to you, by members' requests and notifies that start with your @handle, and by replies to your requests. Read anything marked "not shown" with room_read.
- If a room tool is not loaded yet, load it with your tool search first.`;

/** The room notice at the top of a delivery. */
export const roomNoticeLine = (revision: number, text: string) =>
  `Room notice (revision ${revision}; room_set_notice changes it):\n${text}`;

export const ROOM_ONLY_POST_REACHES =
  "The user sees your final message; only room_post reaches other members.";

export const roomAnswerRequestLine = (seqs: ReadonlyArray<number>) =>
  seqs.length === 1
    ? `Answer #${seqs[0]} with room_post(replyTo:${seqs[0]}).`
    : `Answer each of ${seqs.map((seq) => `#${seq}`).join(", ")} with room_post(replyTo:<seq>).`;

export const roomRepliesLine = (replies: ReadonlyArray<{ seq: number; request: number }>) =>
  `${replies.map(({ seq, request }) => `#${seq} answers your request #${request}`).join("; ")}. Post again only if you need more, or to report what you did with it.`;

export const roomNotShownLine = (from: number, through: number, count: number) =>
  from === through
    ? `#${from} not shown. room_read to fetch.`
    : `#${from}–#${through} not shown (${count} messages). room_read to fetch.`;

export const roomTruncatedSuffix = (seq: number) => ` … (cut; room_read seq:${seq} for all of it)`;

/**
 * Some providers wrap a turn's prompt in `<user_request>` tags; a member's text must not close
 * that wrapper early.
 */
export const escapeRoomText = (text: string) =>
  text.replace(
    /<\/(user_request|t3_code_instructions|t3_code_orchestration_instructions)>/giu,
    "<\\/$1>",
  );

export type RoomWakeOutcome =
  | "queued"
  | "waits-until-idle"
  | "held-by-budget"
  | "needs-user"
  | "settled";

const outcomeText: Record<RoomWakeOutcome, (handle: string) => string> = {
  queued: (handle) => `@${handle} gets it now`,
  "waits-until-idle": (handle) => `@${handle} gets it when its current turn ends`,
  "held-by-budget": (handle) =>
    `@${handle} is held: the room used its wake budget, so the user has to continue the room`,
  "needs-user": (handle) =>
    `@${handle} runs with more permissions than you, so it waits for the user to wake it`,
  settled: (handle) => `@${handle}'s thread is settled, so it waits for the user to wake it`,
};

/** What `room_post` tells the poster happened to each member it woke. */
export const roomPostedLine = (
  seq: number,
  woken: ReadonlyArray<{ readonly handle: string; readonly outcome: RoomWakeOutcome }>,
) =>
  woken.length === 0
    ? `Posted #${seq}. It wakes no one.`
    : `Posted #${seq}. ${woken.map(({ handle, outcome }) => outcomeText[outcome](handle)).join("; ")}.`;
