import { resolveModelShortName } from "@t3tools/client-runtime/provider-clients";
import { mentionQueryAt, roomEffortSuffix } from "@t3tools/client-runtime/state/room-presentation";
import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import { type RoomMember, roomLeadingMentions } from "@t3tools/contracts/room";
import type { ServerProvider } from "@t3tools/contracts/server";

/** A member as the room names it: by its model and effort, or the name the user gave it. */
export interface RoomSpeaker {
  readonly threadId: ThreadId;
  readonly handle: string;
  readonly name: string;
  readonly title: string | null;
  /** The provider driver whose icon the member shows, or null when unknown. */
  readonly driver: string | null;
  /** Its place in the room's join order, which picks its color; null once it left. */
  readonly tone: number | null;
}

/** A model and its abbreviated effort, as the room names members: "Opus 5.5 xh". */
export function roomModelName(
  selection: ModelSelection,
  providers: ReadonlyArray<Pick<ServerProvider, "instanceId" | "driver" | "models">>,
): string {
  const provider = providers.find((candidate) => candidate.instanceId === selection.instanceId);
  const model = provider?.models.find((candidate) => candidate.slug === selection.model);
  const name =
    (model === undefined ? undefined : resolveModelShortName(model, provider?.driver)) ??
    model?.name ??
    selection.model;
  const effort = roomEffortSuffix(selection, model?.capabilities?.optionDescriptors ?? []);
  return effort === null ? name : `${name} ${effort}`;
}

/** The room's members as speakers, from their threads' model and title where those are known. */
export function roomSpeakers(input: {
  readonly members: ReadonlyArray<Pick<RoomMember, "threadId" | "handle" | "displayName">>;
  readonly threads: ReadonlyArray<{
    readonly title: string;
    readonly modelSelection: ModelSelection;
  } | null>;
  readonly providers: ReadonlyArray<Pick<ServerProvider, "instanceId" | "driver" | "models">>;
}): ReadonlyArray<RoomSpeaker> {
  return input.members.map((member, index) => {
    const thread = input.threads[index] ?? null;
    const selection = thread?.modelSelection ?? null;
    return {
      threadId: member.threadId,
      handle: member.handle,
      name:
        member.displayName ??
        (selection === null ? `@${member.handle}` : roomModelName(selection, input.providers)),
      title: thread?.title ?? null,
      driver:
        selection === null
          ? null
          : (input.providers.find((provider) => provider.instanceId === selection.instanceId)
              ?.driver ?? null),
      tone: index,
    };
  });
}

/** Puts `@handle` at the start of the draft, which asks that member, unless it is there already. */
export function askInDraft(text: string, handle: string): string {
  const { mentions } = roomLeadingMentions(text);
  if (mentions !== "all" && mentions.includes(handle)) return text;
  return `@${handle} ${text.trimStart()}`;
}

/** Takes one member's mention, or every mention, off the start of the draft. */
export function unaskInDraft(text: string, handle: string | null): string {
  const { mentions, bodyStart } = roomLeadingMentions(text);
  if (bodyStart === 0) return text;
  const body = text.slice(bodyStart);
  if (handle === null) return body;
  if (mentions === "all" || !mentions.includes(handle)) return text;
  const kept = mentions.filter((candidate) => candidate !== handle);
  return kept.length === 0 ? body : `${kept.map((kept) => `@${kept}`).join(" ")} ${body}`;
}

/** Replaces the `@` mention being typed before the caret with a member's handle. */
export function completeMentionInDraft(
  text: string,
  caret: number,
  handle: string,
): { readonly text: string; readonly caret: number } | null {
  const query = mentionQueryAt(text, caret);
  if (query === null) return null;
  const inserted = `@${handle} `;
  return {
    text: `${text.slice(0, query.start)}${inserted}${text.slice(caret)}`,
    caret: query.start + inserted.length,
  };
}

/**
 * Whom the draft wakes among the members: the ones it starts with, and the author of the member
 * message it replies to. Empty when it wakes everyone.
 */
export function draftRecipients<Speaker extends Pick<RoomSpeaker, "handle">>(
  text: string,
  speakers: ReadonlyArray<Speaker>,
  replyHandle: string | null,
): ReadonlyArray<Speaker> {
  const { mentions } = roomLeadingMentions(text);
  if (mentions === "all") return [];
  return speakers.filter(
    (speaker) => mentions.includes(speaker.handle) || speaker.handle === replyHandle,
  );
}
