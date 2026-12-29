import {
  collectComposerModelMentions,
  formatComposerModelMention,
  leadingComposerAddressees,
} from "@t3tools/client-runtime/composer-model-mentions";
import type { ThreadId } from "@t3tools/contracts/baseSchemas";

import {
  HOST_MEMBER,
  memberKeyOf,
  type ThreadMember,
  type ThreadMemberKey,
  type ThreadMembers,
} from "./threadChat.logic";

/** A model a message goes to. */
export interface Recipient {
  readonly key: ThreadMemberKey;
  readonly instanceId: string;
  readonly model: string;
  /** Asks for a new one that does not remember the earlier conversation with this model. */
  readonly fresh: boolean;
  /** The prompt text that names it. */
  readonly source: string;
}

type ModelRef = { readonly instanceId: string; readonly model: string };

const keyOfModel = (model: ModelRef, members: ThreadMembers, fresh: boolean): ThreadMemberKey =>
  !fresh && memberKeyOf(model) === memberKeyOf(members.list[0]!) ? HOST_MEMBER : memberKeyOf(model);

/** The member as a recipient. The thread's own agent has no other conversation to start afresh. */
export function memberRecipient(member: ThreadMember, fresh = false): Recipient {
  const { key, instanceId, model } = member;
  return {
    key,
    instanceId,
    model,
    fresh,
    source: formatComposerModelMention(instanceId, model, fresh),
  };
}

export interface DraftRecipients {
  /** Empty when the draft names no one, so the thread's own agent answers. */
  readonly named: ReadonlyArray<Recipient>;
  readonly body: string;
  /** Models the body only mentions, that do not get the message. */
  readonly mentioned: ReadonlyArray<Recipient>;
  /** Where the names that open the draft end. */
  readonly end: number;
}

/** Who a draft goes to, read from its opening names as the server routes them. */
export function draftRecipients(
  prompt: string,
  members: ThreadMembers,
  /** Threads the draft's thread chips point at, by chip id. */
  chips: ReadonlyMap<string, ThreadId>,
): DraftRecipients {
  const memberOfChip = (contextId: string) => {
    const threadId = chips.get(contextId);
    const key = threadId === undefined ? undefined : members.keyByThread.get(threadId);
    return members.list.find((member) => member.key === key);
  };
  const { targets, body, end } = leadingComposerAddressees(
    prompt,
    (contextId) => memberOfChip(contextId) !== undefined,
  );
  const named = targets.map((target): Recipient => {
    if (target.kind === "thread")
      return { ...memberRecipient(memberOfChip(target.contextId)!), source: target.source };
    const { instanceId, model, fresh, source } = target.mention;
    return { key: keyOfModel(target.mention, members, fresh), instanceId, model, fresh, source };
  });
  const mentioned = new Map<ThreadMemberKey, Recipient>();
  for (const { instanceId, model, fresh, source } of collectComposerModelMentions(body)) {
    const key = keyOfModel({ instanceId, model }, members, fresh);
    if (named.length === 0 && key === HOST_MEMBER) continue;
    if (!mentioned.has(key) && !named.some((recipient) => recipient.key === key))
      mentioned.set(key, { key, instanceId, model, fresh, source });
  }
  return { named, body, end, mentioned: [...mentioned.values()] };
}

/** The draft with these names in front of what it says. */
export const promptTo = (recipients: ReadonlyArray<Recipient>, body: string): string =>
  recipients.map((recipient) => `${recipient.source} `).join("") + body;

/** Names the model, or drops it when it was named the same way; a model is asked once. */
export function toggleRecipient(
  named: ReadonlyArray<Recipient>,
  choice: Recipient,
): ReadonlyArray<Recipient> {
  const current = named.find((recipient) => recipient.key === choice.key);
  if (current === undefined) return [...named, choice];
  return current.fresh === choice.fresh
    ? named.filter((recipient) => recipient !== current)
    : named.map((recipient) => (recipient === current ? choice : recipient));
}

/** What the user may type after `@` for each member, lowercase and longest first. */
export type MemberNames = ReadonlyArray<{
  readonly member: ThreadMember;
  readonly names: ReadonlyArray<string>;
}>;

/** A member goes by its whole name or any one word of it, unless another member shares that. */
export function memberNames(
  speakers: ReadonlyArray<{ readonly member: ThreadMember; readonly name: string }>,
): MemberNames {
  const all = speakers.map(({ member, name }) => {
    const whole = name.toLowerCase();
    const words = whole.split(/[^\p{L}\p{N}.]+/u).filter((word) => /\p{L}{2}/u.test(word));
    return {
      member,
      names: [
        ...new Set([whole, whole.replace(/\s+/gu, "-"), whole.replace(/\s+/gu, ""), ...words]),
      ],
    };
  });
  return all.map(({ member, names }) => ({
    member,
    names: names
      .filter((name) =>
        all.every((other) => other.member === member || !other.names.includes(name)),
      )
      .sort((a, b) => b.length - a.length),
  }));
}

const FRESH_WORD = String.raw`新的?|new`;
const FRESH_PREFIX = new RegExp(String.raw`^(?:${FRESH_WORD})\s?`, "iu");
const BEFORE_MENTION = /(?:^|[\s,，、。！？；：(（「【["'])$/u;
// `@opus.md` and `@neon-docs` name files, and one may still be on its way after `@opus.`.
const NAME_GOES_ON = /^(?:[a-z0-9_]|[-./:](?:[a-z0-9]|$))/iu;

/** Splits what was typed after `@` into whether it asks for a new one and the model's name. */
export function splitFreshQuery(query: string): { readonly fresh: boolean; readonly name: string } {
  const prefix = FRESH_PREFIX.exec(query);
  return { fresh: prefix !== null, name: query.slice(prefix?.[0].length ?? 0) };
}

export function memberMatches(names: ReadonlyArray<string>, query: string): boolean {
  const typed = query.toLowerCase();
  return names.some((name) => name.startsWith(typed));
}

/** The member named at `at`. Null while the text up to `until` may still become a longer name. */
function typedMentionAt(text: string, at: number, until: number, names: MemberNames) {
  if (text[at] !== "@" && text[at] !== "＠") return null;
  const typed = text.slice(at + 1, at + 200).toLowerCase();
  const prefix = FRESH_PREFIX.exec(typed)?.[0].length ?? 0;
  for (const skip of prefix === 0 ? [0] : [0, prefix]) {
    const soFar = typed.slice(skip, until - at - 1);
    for (const { member, names: known } of names) {
      const name = known.find(
        (name) =>
          typed.startsWith(name, skip) && !NAME_GOES_ON.test(typed.slice(skip + name.length)),
      );
      if (name === undefined) continue;
      if (known.some((longer) => longer.length > soFar.length && longer.startsWith(soFar)))
        return null;
      return {
        source: memberRecipient(member, skip > 0).source,
        end: at + 1 + skip + name.length,
      };
    }
  }
  return null;
}

const BETWEEN_NAMES = /^\s*(?:[,，、&]|和|跟|与|and(?=\s))?\s*/iu;

export interface PromptEdit {
  readonly start: number;
  readonly end: number;
  readonly replacement: string;
}

/**
 * Turns a member's name typed by hand into a chip once the text goes on after it: every name that
 * opens the draft, or the last one before the caret further in. Null when there is none.
 */
export function typedMentionEdit(
  text: string,
  caret: number,
  names: MemberNames,
  openingEnd: number,
): PromptEdit | null {
  const before = text.slice(0, caret);
  if (!/[@＠]/u.test(before) || before.split("`").length % 2 === 0) return null;
  const sources: string[] = [];
  let end = openingEnd;
  for (;;) {
    const at = end + BETWEEN_NAMES.exec(text.slice(end))![0].length;
    const mention = typedMentionAt(text, at, caret, names);
    if (mention === null || mention.end >= caret) break;
    sources.push(mention.source);
    end = mention.end;
  }
  if (sources.length > 0) {
    // The comma after a name is spent once the name is a chip.
    end += /^[^\S\n]*[，、,：:]?[^\S\n]*/u.exec(text.slice(end, caret))![0].length;
    return {
      start: openingEnd,
      end,
      replacement: `${openingEnd === 0 ? "" : " "}${sources.join(" ")} `,
    };
  }
  const at = Math.max(before.lastIndexOf("@"), before.lastIndexOf("＠"));
  if (!BEFORE_MENTION.test(text.slice(0, at))) return null;
  const mention = typedMentionAt(text, at, caret, names);
  if (mention === null || mention.end >= caret) return null;
  // A model's slug runs to the next space.
  const spaced = /^\s/u.test(text.slice(mention.end));
  return { start: at, end: mention.end, replacement: `${mention.source}${spaced ? "" : " "}` };
}

/** Where the caret lands once the edit before it is made. */
export const caretAfterEdit = (caret: number, edit: PromptEdit): number =>
  edit.start + edit.replacement.length + Math.max(0, caret - edit.end);

const SPACED_MENTION = new RegExp(String.raw`[@＠]((?:(?:${FRESH_WORD})\s)?[^\s@＠，、,]*)$`, "iu");

/**
 * The name being typed where the usual `@` menu does not see one: after `@新的 `, whose space ends
 * a path, and after a full-width `＠`.
 */
export function memberMentionTrigger(text: string, caret: number, names: MemberNames) {
  const before = text.slice(Math.max(0, caret - 80), caret);
  const match = SPACED_MENTION.exec(before);
  if (match === null) return null;
  const query = match[1]!;
  if (match[0].startsWith("@") && !/\s/u.test(query)) return null;
  const rangeStart = caret - match[0].length;
  if (!BEFORE_MENTION.test(text.slice(0, rangeStart))) return null;
  const { name } = splitFreshQuery(query);
  if (!names.some((known) => memberMatches(known.names, name))) return null;
  return { kind: "path" as const, query, rangeStart, rangeEnd: caret };
}
