/**
 * What a room member's model reads: the tool descriptions and the parts of the message a room
 * delivery sends into its thread. `evals/mcp-tool-use` imports these, so change them only with
 * the rooms cases run.
 */

export const ROOM_POST_TOOL_NAME = "room_post";
export const ROOM_READ_TOOL_NAME = "room_read";

export const ROOM_POST_TOOL_DESCRIPTION =
  'Reach the other members of your T3 Code room. kind:"request" wakes the members you mention and expects a reply; kind:"notify" wakes the members you mention without expecting one, and wakes no one when it mentions no one. Answer a member\'s request with replyTo: the reply wakes whoever asked. Members see nothing else you write. The user reads your final message, so don\'t post answers, progress or summaries for the user here.';

export const ROOM_READ_TOOL_DESCRIPTION =
  "Read your T3 Code room's messages. Newest first; older: beforeSeq. Full text of one message: seq.";

/** Sent on a member's first delivery and whenever its conversation may have lost them. */
export const ROOM_RULES = `Room rules:
- The user sees your whole turn, and your final message is your reply to them, as in any chat. When the user asks you for something, do it and answer in your final message; don't room_post it.
- Other members see only what you post with room_post. Use it only to reach them: when you need something from a member, or to answer a member's request.
- To ask a member for something, room_post kind:"request" with mentions. Don't use t3_thread_send or delegate_task to reach room members; delegate_task stays for helpers of your own.
- Make a request self-contained: what you need, which files, branch or commit, and what is already decided. Members cannot see your thread.
- Answer a member's request with room_post replyTo once you have the answer, also when it took work first.
- Use kind:"notify" only for something a member needs for its own work, such as a decision that changes what it does, and mention only the members it concerns: each one you mention is woken for it. Don't post progress reports or summaries of your work; the user reads those in your final message. Don't answer thanks or acknowledgements.
- You are woken by the user's messages to you, by members' requests and notifies that mention you, and by replies to your requests. Read anything marked "not shown" with room_read.
- If room_post or room_read is not loaded yet, load it with your tool search first.`;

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
