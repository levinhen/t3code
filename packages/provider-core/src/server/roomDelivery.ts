/**
 * What a room member's model reads: the tool descriptions and the parts of the message a room
 * delivery sends into its thread. `evals/mcp-tool-use` imports these, so change them only with
 * the rooms cases run.
 */

export const ROOM_POST_TOOL_NAME = "room_post";
export const ROOM_READ_TOOL_NAME = "room_read";
export const ROOM_SET_NOTICE_TOOL_NAME = "room_set_notice";

export const ROOM_POST_TOOL_DESCRIPTION =
  'Reach other threads in your T3 Code room or private thread family. For main/subthread conversations pass scope:"family"; @main names the main thread. ' +
  'Only @handles at the very start of the text wake members, as in "@codex @claude Please…"; ' +
  "@handles later in the text just refer to them. " +
  'kind:"request" wakes the members it starts with and expects a reply. ' +
  'kind:"notify" wakes the members it starts with without expecting one; start it with no @handle when no member has to act on it. ' +
  "Answer a member's request with replyTo: the reply wakes whoever asked. " +
  "Members see nothing else you write. " +
  "The user reads your final message, so don't post answers, progress or summaries for the user here.";

export const ROOM_READ_TOOL_DESCRIPTION =
  'Read your T3 Code room or private thread family\'s members, notice and messages. Use scope:"family" for main/subthreads. Newest first; older: beforeSeq. Find earlier messages by words: query. Full text of one message: seq.';

export const ROOM_SET_NOTICE_TOOL_DESCRIPTION =
  "Replace your T3 Code room's notice: the compact shared index every thread in the task group gets automatically: " +
  "who owns what, branches, settled interfaces or conventions, key verified file entry points that save other threads re-exploring, " +
  "and paths to detailed notes in the group's shared folder. " +
  "Write the whole notice concisely, keeping what still holds and replacing raw prompt text or stale lines; " +
  "the user and other members edit it too. It wakes no one, so room_post to a member that must act on a change.";

/** Sent on a member's first delivery and whenever its conversation may have lost them. */
export const ROOM_RULES = [
  "Room rules:",
  "- The user sees your whole turn, and your final message is your reply to them, as in any chat. When the user asks you for something, do it and answer in your final message; don't room_post it.",
  "- Other members see only what you post with room_post. Use it only to reach them: when you need something from a member, or to answer a member's request.",
  '- To ask a member for something, room_post kind:"request" with text that starts with its @handle. Only @handles at the very start of the text wake members. Don\'t use t3_thread_send or t3_dispatch to reach room members; t3_dispatch subs stay for helpers of your own.',
  "- Each member's thread works on the task the member list shows. To hand work to another member, ask the one the user named by @handle, or else the one whose task covers the work; a handle or model that only matches a name the user used is not enough. When no member's task covers it, start a new thread for it with a t3_dispatch main item, not a sub, instead of pulling a member off its task; the new thread joins this room.",
  "- Make a request self-contained: what you need, which files, branch or commit, and what is already decided. Members cannot see your thread.",
  "- Answer a member's request with room_post replyTo once you have the answer, also when it took work first.",
  "- Use kind:\"notify\" only for something a member needs for its own work, such as a decision that changes what it does, and start it with only the members that must act on it: each one is woken for it. Don't post progress reports or summaries of your work; the user reads those in your final message. Don't answer thanks or acknowledgements.",
  "- Keep the room notice current with room_set_notice as a compact shared index for the whole task group: " +
    "who does what, branches, settled interfaces or conventions, key verified entry points you uncovered that save other threads re-exploring, " +
    "and paths to detailed notes in the task group's shared folder. " +
    "Distill a raw opening prompt or replace stale lines while keeping what still holds; skip status updates, thanks and trivial fixes.",
  "- You are woken by the user's messages to you, by members' requests and notifies that start with your @handle, and by replies to your requests. Read anything marked \"not shown\" with room_read.",
  "- If a room tool is not loaded yet, load it with your tool search first.",
].join("\n");

/** The room notice at the top of a delivery. */
export const roomNoticeLine = (revision: number, text: string) =>
  `Room notice (revision ${revision}; room_set_notice changes it):\n${text}`;

const noticeEncoder = new TextEncoder();
const noticeDecoder = new TextDecoder();

/** Leaves room for the `Room notice` prefix and suffix inside Codex's 4,000-byte context entry cap. */
export const ROOM_NOTICE_CONTEXT_MAX_BYTES = 3_400;

const clipNoticeUtf8 = (text: string, maxBytes: number, cutSuffix: string): string => {
  const bytes = noticeEncoder.encode(text);
  if (bytes.byteLength <= maxBytes) return text;
  const sliced = noticeDecoder.decode(bytes.subarray(0, maxBytes)).replace(/\uFFFD+$/u, "");
  return `${sliced}${cutSuffix}`;
};

/**
 * The room notice block sent into a task group thread's turn context. Null before the room has
 * ever had a notice (revision 0), or for non-members when the notice is empty.
 */
export function formatRoomNoticeContext(
  notice: { readonly text: string; readonly revision: number },
  options?: { readonly roomMember?: boolean | undefined },
): string | null {
  if (notice.revision <= 0) return null;
  const escaped = escapeRoomText(notice.text);
  if (options?.roomMember === true) {
    if (escaped.length === 0) {
      return `Room notice (revision ${notice.revision}; room_set_notice changes it): (empty)`;
    }
    return roomNoticeLine(
      notice.revision,
      clipNoticeUtf8(escaped, ROOM_NOTICE_CONTEXT_MAX_BYTES, " … (cut; room_read for all of it)"),
    );
  }
  if (escaped.length === 0) return null;
  return `Task group notice:\n${clipNoticeUtf8(escaped, ROOM_NOTICE_CONTEXT_MAX_BYTES, " …")}`;
}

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
