import { useAtomValue } from "@effect/atom-react";
import { parseThreadKey, threadKey } from "@t3tools/client-runtime/state/entities";
import type { AssistantCitation } from "@t3tools/contracts/assistantCitations";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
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

/** A member as the thread shows it: its model's name or its screen's, and a color of its own. */
export interface ThreadSpeaker extends AvatarSpeaker {
  readonly name: string;
  readonly tone: number;
  readonly member: ThreadMember;
}
export type ThreadSpeakers = ReadonlyMap<ThreadMemberKey, ThreadSpeaker>;

export const presentationAtom = (environmentId: EnvironmentId, instanceId: string, model: string) =>
  modelMentionPresentationAtom(`${environmentId}\u0000${modelMentionKey(instanceId, model)}`);

const speakerOf = (
  member: ThreadMember,
  presentation: ModelMentionPresentation | null,
  tone: number,
): ThreadSpeaker => {
  const name = member.screen ?? presentation?.label ?? member.model;
  return {
    member,
    name,
    handle: name,
    tone,
    provider:
      presentation === null
        ? undefined
        : { ...presentation, displayName: presentation.providerDisplayName },
  };
};

const hostSpeakersFamily = Atom.family((key: string) =>
  Atom.make((get): ThreadSpeakers => {
    const [, instanceId, model] = key.split("\u0000") as [string, string, string];
    const presentation = get(modelMentionPresentationAtom(key));
    const host = { key: HOST_MEMBER, instanceId: ProviderInstanceId.make(instanceId), model };
    const member = { ...host, threadIds: [], currentThreadId: null };
    const [tone] = memberTones([presentation?.driverKind]);
    return new Map([[HOST_MEMBER, speakerOf(member, presentation, tone!)]]);
  }).pipe(Atom.withLabel("web-thread-host-speakers")),
);

/** A model speaking for the thread by itself: the only one there, or the one an older turn ran on. */
export const hostSpeakersAtom = (
  environmentId: EnvironmentId,
  { instanceId, model }: Pick<ModelSelection, "instanceId" | "model">,
) => hostSpeakersFamily(`${environmentId}\u0000${modelMentionKey(instanceId, model)}`);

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
      members.map(
        (member, index) =>
          [member.key, speakerOf(member, shown[index] ?? null, tones[index]!)] as const,
      ),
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
