import { isReasoningSelect } from "@t3tools/client-runtime/model-traits";
import type {
  RoomMemberStatus,
  RoomRequestState,
} from "@t3tools/client-runtime/state/room-timeline";
import { readSelectedEffortValue } from "@t3tools/client-runtime/state/thread-execution";
import type { ModelSelection, RoomMessage, ThreadId } from "@t3tools/contracts";
import { DEFAULT_VARIANT_CHOICE_ID, getProviderOptionCurrentValue } from "@t3tools/shared/model";
import { msg } from "gt-react";

import { m, type MessageResolver } from "~/i18n/messages";
import type { ProviderInstanceEntry } from "~/providerInstances";
import { getTriggerDisplayModelName } from "../chat/providerIconUtils";

/** Who speaks in the room: a member by its model, effort and thread, not by its handle. */
export interface RoomSpeaker {
  readonly threadId: ThreadId;
  readonly handle: string;
  /** Model and effort, such as "Opus 5.5 xh"; the handle when the model is unknown. */
  readonly name: string;
  readonly title: string | null;
  readonly provider: ProviderInstanceEntry | undefined;
}

/** A member in a line of text, such as "Opus 5.5 xh (实现群聊…)". */
export function roomSpeakerLabel(speaker: RoomSpeaker): string {
  return speaker.title === null
    ? speaker.name
    : `${speaker.name} (${roomTitlePrefix(speaker.title)})`;
}

/** Whether what follows a typed `@` finds the member: by handle, model or thread title. */
export function matchesMentionQuery(speaker: RoomSpeaker, query: string): boolean {
  const lower = query.toLowerCase();
  return (
    speaker.handle.startsWith(lower) ||
    speaker.name.toLowerCase().includes(lower) ||
    (speaker.title?.toLowerCase().includes(lower) ?? false)
  );
}

/**
 * The `@` mention being typed just before the caret, or null when the caret is not in one. The
 * query may be a model or a title, not only a handle, so it takes any text up to a space.
 */
export function mentionQueryAt(
  text: string,
  caret: number,
): { readonly start: number; readonly query: string } | null {
  const before = text.slice(0, caret);
  const match = /(^|\s)@([^\s@]*)$/u.exec(before);
  if (match === null) return null;
  return { start: caret - match[2]!.length - 1, query: match[2]! };
}

/** The members' handles typed out in full as `@handle`, which ask them like a picked mention. */
export function typedMentions(text: string, handles: ReadonlyArray<string>): ReadonlyArray<string> {
  const typed = new Set(
    [...text.matchAll(/(?:^|\s)@([a-z0-9-]+)(?![a-z0-9-])/gu)].map((match) => match[1]!),
  );
  return handles.filter((handle) => typed.has(handle));
}

/** Replaces the `@query` before the caret with `@handle `. */
export function applyMention(
  text: string,
  caret: number,
  handle: string,
): { readonly text: string; readonly caret: number } | null {
  const token = mentionQueryAt(text, caret);
  if (token === null) return null;
  const inserted = `@${handle} `;
  return {
    text: `${text.slice(0, token.start)}${inserted}${text.slice(caret)}`,
    caret: token.start + inserted.length,
  };
}

/**
 * A system message in the reader's language; `text` is the server's English fallback.
 * `currentHandle` is the joined member's handle now, which a rename may have changed.
 */
export function roomSystemText(
  message: RoomMessage,
  resolve: MessageResolver = m,
  currentHandle?: string,
): string {
  const args = message.systemArgs ?? {};
  const handle = args.handle ?? "";
  switch (message.systemKind) {
    case "member-joined":
      return resolve(msg("@{handle} joined the room.", { handle: currentHandle ?? handle }));
    case "member-left":
      return resolve(msg("@{handle} left the room.", { handle }));
    case "paused":
      return resolve(msg("You paused the room."));
    case "resumed":
      return resolve(msg("You resumed the room."));
    case "stopped":
      return resolve(msg("You stopped the room's work."));
    case "budget-reached":
      return resolve(
        msg(
          "{count, plural, one {Members woke each other {count} time since your last message.} other {Members woke each other {count} times since your last message.}} Continue to let them go on.",
          { count: Number(args.used ?? 0) },
        ),
      );
    case "wake-blocked":
      return resolve(
        msg(
          "@{sender} has fewer permissions than @{target}, so its #{seq} waits for you to wake @{target}.",
          { sender: args.sender ?? "", target: args.target ?? "", seq: args.seq ?? "" },
        ),
      );
    case "closed":
      return resolve(msg("You closed the room."));
    case "reopened":
      return resolve(msg("You reopened the room."));
    case undefined:
      return message.text;
  }
}

const REQUEST_STATE_LABEL = {
  waiting: msg("waiting", { $context: "a room member has not started on a request yet" }),
  held: msg("held by the budget"),
  blocked: msg("needs you to wake it"),
  delivering: msg("on its way", { $context: "a room request being delivered to a member" }),
  working: msg("working on it"),
  replied: msg("replied"),
  ended: msg("ended without replying"),
  done: msg("done", { $context: "a room member finished the turn your message started" }),
  interrupted: msg("interrupted", { $context: "a room member's turn was stopped" }),
  failed: msg("failed", { $context: "a room member's turn" }),
  dropped: msg("dropped", { $context: "a room request a member will no longer get" }),
} satisfies Record<RoomRequestState, ReturnType<typeof msg>>;

export function roomRequestStateLabel(state: RoomRequestState, resolve: MessageResolver = m) {
  return resolve(REQUEST_STATE_LABEL[state]);
}

const MEMBER_STATUS_LABEL = {
  idle: msg("Idle", { $context: "room member status" }),
  working: msg("Working for the room"),
  "working-private": msg("In a private turn"),
  queued: msg("Queued", { $context: "room member status" }),
  "needs-approval": msg("Needs approval"),
  asking: msg("Asking a question"),
  failed: msg("Failed", { $context: "room member status" }),
  "waiting-for-writer": msg("Waiting for another writer"),
} satisfies Record<RoomMemberStatus, ReturnType<typeof msg>>;

export function roomMemberStatusLabel(status: RoomMemberStatus, resolve: MessageResolver = m) {
  return resolve(MEMBER_STATUS_LABEL[status]);
}

/** Whom the user's message wakes, as the composer says it before sending, by the members' names. */
export function composerAudience(
  input: { readonly names: ReadonlyArray<string>; readonly memberCount: number },
  resolve: MessageResolver = m,
): string {
  if (input.names.length > 0) {
    return resolve(msg("Wakes {handles}", { handles: input.names.join(", ") }));
  }
  return input.memberCount === 0
    ? resolve(msg("No members yet"))
    : resolve(msg("Wakes every member"));
}

const EFFORT_ABBREVIATIONS: Readonly<Record<string, string>> = {
  minimal: "min",
  medium: "med",
  xhigh: "xh",
};

/** A member's model and reasoning effort as the room names it, such as "Opus 5.5 xh". */
export function roomSpeakerModelName(
  selection: ModelSelection,
  provider: Pick<ProviderInstanceEntry, "driverKind" | "models"> | undefined,
): string {
  const model = provider?.models.find((candidate) => candidate.slug === selection.model);
  const name =
    model === undefined ? selection.model : getTriggerDisplayModelName(model, provider?.driverKind);
  const descriptors = model?.capabilities?.optionDescriptors ?? [];
  const effort =
    readSelectedEffortValue(selection, descriptors) ??
    getProviderOptionCurrentValue(descriptors.find(isReasoningSelect), selection);
  if (typeof effort !== "string" || effort === DEFAULT_VARIANT_CHOICE_ID) return name;
  return `${name} ${EFFORT_ABBREVIATIONS[effort] ?? effort}`;
}

const WIDE_CHARACTER =
  /[\u1100-\u115F\u2E80-\uA4CF\uAC00-\uD7A3\uF900-\uFAFF\uFE30-\uFE4F\uFF00-\uFF60\uFFE0-\uFFE6]/u;

/** The start of a thread title, cut at about eight CJK or sixteen Latin characters. */
export function roomTitlePrefix(title: string, width = 16): string {
  let used = 0;
  let prefix = "";
  for (const character of title) {
    used += WIDE_CHARACTER.test(character) ? 2 : 1;
    if (used > width) return `${prefix.trimEnd()}…`;
    prefix += character;
  }
  return title;
}
