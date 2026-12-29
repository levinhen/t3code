import type { ProviderOptionDescriptor } from "@t3tools/contracts/model";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type { RoomMessage } from "@t3tools/contracts/room";
import {
  DEFAULT_VARIANT_CHOICE_ID,
  getModelSelectionStringOptionValue,
  getProviderOptionCurrentValue,
} from "@t3tools/shared/model";
import { type M, mSource, type Msg, msg, part, plural } from "gt-i18n";

import { isReasoningSelect } from "../modelTraits.ts";
import type { RoomMemberStatus, RoomRequestState } from "./roomTimeline.ts";
import { REASONING_EFFORT_OPTION_IDS } from "./threadExecution.ts";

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
  const explicitEffort = [
    ...descriptors.flatMap((descriptor) =>
      descriptor.type === "select" && descriptor.role === "reasoning" ? [descriptor.id] : [],
    ),
    ...REASONING_EFFORT_OPTION_IDS,
  ]
    .map((id) => getModelSelectionStringOptionValue(selection, id))
    .find((value) => value && value !== DEFAULT_VARIANT_CHOICE_ID);
  const effort =
    explicitEffort ?? getProviderOptionCurrentValue(descriptors.find(isReasoningSelect), selection);
  if (typeof effort !== "string" || effort === DEFAULT_VARIANT_CHOICE_ID) return null;
  return EFFORT_ABBREVIATIONS[effort] ?? effort;
}

/**
 * How a system line names a member: by handle, and by its thread when the line records one. The
 * room's lines use the label the timeline gives it; a member the reader cannot place stays `@handle`.
 */
export type RoomMemberNamer = (handle: string, threadId: string | undefined) => string;

const handleOnly: RoomMemberNamer = (handle) => `@${handle}`;

/** A system message in the reader's language; `text` is the server's English fallback. */
export function roomSystemText(
  message: RoomMessage,
  resolve: M = mSource,
  nameOf: RoomMemberNamer = handleOnly,
): string {
  const args = message.systemArgs ?? {};
  const name = nameOf(args.handle ?? "", args.threadId);
  switch (message.systemKind) {
    case "member-joined":
      return resolve(msg`${{ name }} joined.`);
    case "member-left":
      return resolve(msg`${{ name }} left.`);
    case "paused":
      return resolve(msg("You paused the discussion."));
    case "resumed":
      return resolve(msg("You resumed the discussion."));
    case "stopped":
      return resolve(msg("You stopped the discussion."));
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
    case "wake-blocked": {
      const sender = nameOf(args.sender ?? "", undefined);
      const target = nameOf(args.target ?? "", args.threadId);
      return resolve(
        msg`${{ sender }} has fewer permissions than ${{ target }}, so its #${{ seq: args.seq ?? "" }} waits for you to wake ${{ target }}.`,
      );
    }
    case "closed":
      return resolve(msg("You closed the notice board."));
    case "reopened":
      return resolve(msg("You reopened the notice board."));
    case "notice-changed": {
      const cleared = (args.text ?? "").length === 0;
      if (args.editor === "user") {
        return cleared
          ? resolve(msg("You cleared the notice."))
          : resolve(msg("You updated the notice."));
      }
      const editor = nameOf(args.editor ?? "", args.threadId);
      return cleared
        ? resolve(msg`${{ name: editor }} cleared the notice.`)
        : resolve(msg`${{ name: editor }} updated the notice.`);
    }
    case undefined:
      return message.text;
  }
}

/** One line for system messages folded together, such as "3 members joined · Notice updated 6 times". */
export function roomSystemGroupText(
  messages: ReadonlyArray<Pick<RoomMessage, "systemKind">>,
  resolve: M = mSource,
): string {
  const countOf = (kind: RoomMessage["systemKind"]) =>
    messages.filter((message) => message.systemKind === kind).length;
  const joined = countOf("member-joined");
  const left = countOf("member-left");
  const notices = countOf("notice-changed");
  return [
    joined === 0 ? null : membersJoinedText(joined, resolve),
    left === 0 ? null : membersLeftText(left, resolve),
    notices === 0 ? null : noticeChangesText(notices, resolve),
  ]
    .filter((text) => text !== null)
    .join(" · ");
}

const membersJoinedText = (count: number, resolve: M) =>
  resolve(
    msg`${plural(
      { count },
      { one: part`${{ count }} member joined`, other: part`${{ count }} members joined` },
    )}`,
  );

const membersLeftText = (count: number, resolve: M) =>
  resolve(
    msg`${plural(
      { count },
      { one: part`${{ count }} member left`, other: part`${{ count }} members left` },
    )}`,
  );

const noticeChangesText = (count: number, resolve: M) =>
  resolve(
    msg`${plural(
      { count },
      { "=1": "Notice updated once", other: part`Notice updated ${{ count }} times` },
    )}`,
  );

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

export function roomRequestStateLabel(state: RoomRequestState, resolve: M = mSource): string {
  return resolve(REQUEST_STATE_LABEL[state]);
}

const MEMBER_STATUS_LABEL = {
  idle: msg({ context: "room member status" })`Idle`,
  working: msg("Working on a reply"),
  "working-private": msg("In a private turn"),
  queued: msg({ context: "room member status" })`Queued`,
  "needs-approval": msg("Needs approval"),
  asking: msg("Asking a question"),
  failed: msg({ context: "room member status" })`Failed`,
} satisfies Record<RoomMemberStatus, string | Msg>;

export function roomMemberStatusLabel(status: RoomMemberStatus, resolve: M = mSource): string {
  return resolve(MEMBER_STATUS_LABEL[status]);
}

/** Whether the roster folds a member away: its thread is settled and nothing of it is live. */
export function rosterFoldsMember(settled: boolean, status: RoomMemberStatus): boolean {
  return settled && (status === "idle" || status === "failed");
}

/** Whom the user's message wakes when it mentions no one. */
export function composerAudience(memberCount: number, resolve: M = mSource): string {
  return memberCount === 0 ? resolve(msg("No members yet")) : resolve(msg("Wakes every member"));
}
