import type { ModelSelection, ProviderOptionDescriptor, RoomMessage } from "@t3tools/contracts";
import { DEFAULT_VARIANT_CHOICE_ID, getProviderOptionCurrentValue } from "@t3tools/shared/model";
import { type M, mFallback, type Msg, msg, part, plural } from "gt-i18n";

import { isReasoningSelect } from "../modelTraits.ts";
import type { RoomMemberStatus, RoomRequestState } from "./roomTimeline.ts";
import { readSelectedEffortValue } from "./threadExecution.ts";

/** How a member is named in a line: its name, and the start of its thread title when it has one. */
export interface RoomSpeakerName {
  readonly handle: string;
  /** Model and effort, such as "Opus 5.5 xh", or the name the user gave it. */
  readonly name: string;
  readonly title: string | null;
}

const WIDE_CHARACTER = /[ᄀ-ᅟ⺀-꓏가-힣豈-﫿︰-﹏＀-｠￠-￦]/u;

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

/** A member in a line of text, such as "Opus 5.5 xh (实现群聊…)". */
export function roomSpeakerLabel(speaker: Pick<RoomSpeakerName, "name" | "title">): string {
  return speaker.title === null
    ? speaker.name
    : `${speaker.name} (${roomTitlePrefix(speaker.title)})`;
}

/** Whether what follows a typed `@` finds the member: by handle, model or thread title. */
export function matchesMentionQuery(speaker: RoomSpeakerName, query: string): boolean {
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

const EFFORT_ABBREVIATIONS: Readonly<Record<string, string>> = {
  minimal: "min",
  medium: "med",
  xhigh: "xh",
};

/** The reasoning effort a member's name carries, abbreviated, or null for the default. */
export function roomEffortSuffix(
  selection: ModelSelection,
  descriptors: ReadonlyArray<ProviderOptionDescriptor>,
): string | null {
  const effort =
    readSelectedEffortValue(selection, descriptors) ??
    getProviderOptionCurrentValue(descriptors.find(isReasoningSelect), selection);
  if (typeof effort !== "string" || effort === DEFAULT_VARIANT_CHOICE_ID) return null;
  return EFFORT_ABBREVIATIONS[effort] ?? effort;
}

/** A system message in the reader's language; `text` is the server's English fallback. */
export function roomSystemText(message: RoomMessage, resolve: M = mFallback): string {
  const args = message.systemArgs ?? {};
  const handle = args.handle ?? "";
  switch (message.systemKind) {
    case "member-joined":
      return resolve(msg`@${{ handle }} joined the room.`);
    case "member-left":
      return resolve(msg`@${{ handle }} left the room.`);
    case "paused":
      return resolve(msg("You paused the room."));
    case "resumed":
      return resolve(msg("You resumed the room."));
    case "stopped":
      return resolve(msg("You stopped the room's work."));
    case "budget-reached": {
      const count = Number(args.used ?? 0);
      return resolve(
        msg`${plural(
          { count },
          {
            one: part`Members woke each other ${{ count }} time since your last message.`,
            other: part`Members woke each other ${{ count }} times since your last message.`,
          },
        )} Continue to let them go on.`,
      );
    }
    case "wake-blocked":
      return resolve(
        msg`@${{ sender: args.sender ?? "" }} has fewer permissions than @${{ target: args.target ?? "" }}, so its #${{ seq: args.seq ?? "" }} waits for you to wake @${{ target: args.target ?? "" }}.`,
      );
    case "closed":
      return resolve(msg("You closed the room."));
    case "reopened":
      return resolve(msg("You reopened the room."));
    case "notice-changed": {
      const cleared = (args.text ?? "").length === 0;
      if (args.editor === "user") {
        return cleared
          ? resolve(msg("You cleared the room notice."))
          : resolve(msg("You updated the room notice."));
      }
      const editor = args.editor ?? "";
      return cleared
        ? resolve(msg`@${{ handle: editor }} cleared the room notice.`)
        : resolve(msg`@${{ handle: editor }} updated the room notice.`);
    }
    case undefined:
      return message.text;
  }
}

const REQUEST_STATE_LABEL = {
  waiting: msg({ context: "a room member has not started on a request yet" })`waiting`,
  held: msg("held by the budget"),
  blocked: msg("needs you to wake it"),
  delivering: msg({ context: "a room request being delivered to a member" })`on its way`,
  working: msg("working on it"),
  replied: msg("replied"),
  ended: msg("ended without replying"),
  done: msg({ context: "a room member finished the turn your message started" })`done`,
  interrupted: msg({ context: "a room member's turn was stopped" })`interrupted`,
  failed: msg({ context: "a room member's turn" })`failed`,
  dropped: msg({ context: "a room request a member will no longer get" })`dropped`,
} satisfies Record<RoomRequestState, string | Msg>;

export function roomRequestStateLabel(state: RoomRequestState, resolve: M = mFallback): string {
  return resolve(REQUEST_STATE_LABEL[state]);
}

const MEMBER_STATUS_LABEL = {
  idle: msg({ context: "room member status" })`Idle`,
  working: msg("Working for the room"),
  "working-private": msg("In a private turn"),
  queued: msg({ context: "room member status" })`Queued`,
  "needs-approval": msg("Needs approval"),
  asking: msg("Asking a question"),
  failed: msg({ context: "room member status" })`Failed`,
} satisfies Record<RoomMemberStatus, string | Msg>;

export function roomMemberStatusLabel(status: RoomMemberStatus, resolve: M = mFallback): string {
  return resolve(MEMBER_STATUS_LABEL[status]);
}

/** Whether the roster folds a member away: its thread is settled and nothing of it is live. */
export function rosterFoldsMember(settled: boolean, status: RoomMemberStatus): boolean {
  return settled && (status === "idle" || status === "failed");
}

/** Whom the user's message wakes when it mentions no one. */
export function composerAudience(memberCount: number, resolve: M = mFallback): string {
  return memberCount === 0 ? resolve(msg("No members yet")) : resolve(msg("Wakes every member"));
}
