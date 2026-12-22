import { useAtomValue } from "@effect/atom-react";
import { parseThreadKey, threadKey } from "@t3tools/client-runtime/state/entities";
import type { AssistantCitation, EnvironmentId, ScopedThreadRef } from "@t3tools/contracts";
import { Atom } from "effect/reactivity";

import { threadMembersAtom, useThreadMembers } from "~/state/threadMembers";
import {
  type ModelMentionPresentation,
  modelMentionKey,
  modelMentionPresentationAtom,
} from "../chat/ModelMentionChip";
import type { AvatarSpeaker } from "../room/RoomSpeaker";
import {
  HOST_MEMBER,
  memberTones,
  type ThreadMember,
  type ThreadMemberKey,
} from "./threadChat.logic";

/** A member as the thread shows it: its model's name and logo, and a color of its own. */
export interface ThreadSpeaker extends AvatarSpeaker {
  readonly name: string;
  readonly tone: number;
  readonly member: ThreadMember;
}
export type ThreadSpeakers = ReadonlyMap<ThreadMemberKey, ThreadSpeaker>;

export const presentationAtom = (environmentId: EnvironmentId, instanceId: string, model: string) =>
  modelMentionPresentationAtom(`${environmentId}\u0000${modelMentionKey(instanceId, model)}`);

const speakersAtom = Atom.family((key: string) => {
  const { environmentId } = parseThreadKey(key);
  let previous: {
    readonly members: ReadonlyArray<ThreadMember>;
    readonly shown: ReadonlyArray<ModelMentionPresentation | null>;
    readonly speakers: ThreadSpeakers;
  } | null = null;
  return Atom.make((get): ThreadSpeakers | null => {
    const members = get(threadMembersAtom(key))?.list;
    if (members === undefined) return null;
    const shown = members.map((member) =>
      get(presentationAtom(environmentId, member.instanceId, member.model)),
    );
    if (
      previous?.members === members &&
      previous.shown.every((presentation, index) => presentation === shown[index])
    )
      return previous.speakers;
    const tones = memberTones(shown.map((presentation) => presentation?.driverKind));
    const speakers = new Map(
      members.map((member, index) => {
        const presentation = shown[index] ?? null;
        const name = presentation?.label ?? member.model;
        return [
          member.key,
          {
            member,
            name,
            handle: name,
            tone: tones[index]!,
            provider:
              presentation === null
                ? undefined
                : { ...presentation, displayName: presentation.providerDisplayName },
          },
        ] as const;
      }),
    );
    previous = { members, shown, speakers };
    return speakers;
  }).pipe(Atom.withLabel(`web-thread-speakers:${key}`));
});

const NO_SPEAKERS_ATOM = Atom.make<ThreadSpeakers | null>(null);

/** The thread's own agent first; null while it is the only one the user talks to. */
export function useThreadSpeakers(ref: ScopedThreadRef | null): ThreadSpeakers | null {
  return useAtomValue(ref === null ? NO_SPEAKERS_ATOM : speakersAtom(threadKey(ref)));
}

/** Who gave a quoted answer, when it was in the thread the user reads and several models talk there. */
export function useQuotedSpeaker(
  viewed: ScopedThreadRef | null,
  citation: Pick<AssistantCitation, "environmentId" | "threadId"> | undefined,
): ThreadSpeaker | null {
  const members = useThreadMembers(viewed);
  const speakers = useThreadSpeakers(viewed);
  if (citation === undefined || viewed?.environmentId !== citation.environmentId) return null;
  const key =
    citation.threadId === viewed.threadId
      ? HOST_MEMBER
      : members?.keyByThread.get(citation.threadId);
  return (key === undefined ? undefined : speakers?.get(key)) ?? null;
}
