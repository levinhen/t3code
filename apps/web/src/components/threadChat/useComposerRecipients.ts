import type { ThreadContextRecord } from "@t3tools/contracts/composerContext";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { foldSearchText } from "@t3tools/shared/path";
import { useGT } from "gt-react";

import type { ComposerTrigger } from "~/composer-logic";
import { useMemberTasks, useThreadMembers } from "~/state/threadMembers";
import type { ComposerCommandItem } from "../chat/ComposerCommandMenu";
import {
  draftRecipients,
  type DraftRecipients,
  memberMatches,
  memberMentionTrigger,
  memberNames,
  type PromptEdit,
  splitFreshQuery,
  typedMentionEdit,
} from "./recipients";
import { HOST_MEMBER, memberKeyOf } from "./threadChat.logic";
import { type ThreadSpeaker, useThreadSpeakers } from "./threadSpeakers";

export interface ComposerRecipients {
  readonly threadRef: ScopedThreadRef;
  /** The thread's own agent, which answers a message that names no one. */
  readonly host: ThreadSpeaker;
  /** The other models a name reaches, in the order they joined. */
  readonly others: ReadonlyArray<ThreadSpeaker>;
  readonly draft: DraftRecipients;
  /** The `@` being typed that only a thread with several models knows how to read. */
  readonly triggerAt: (text: string, caret: number) => ComposerTrigger | null;
  /** Puts the thread's own models first in the `@` menu. */
  readonly menuItems: (
    trigger: ComposerTrigger | null,
    items: ComposerCommandItem[],
  ) => ComposerCommandItem[];
  /** The edit that makes a name typed by hand a chip. */
  readonly typedEdit: (text: string, caret: number) => PromptEdit | null;
}

/** Whom the draft goes to in a thread with several models; null in any other thread. */
export function useComposerRecipients(
  threadRef: ScopedThreadRef | null,
  prompt: string,
  threadContexts: ReadonlyArray<ThreadContextRecord>,
): ComposerRecipients | null {
  const gt = useGT();
  const members = useThreadMembers(threadRef);
  const speakers = useThreadSpeakers(threadRef);
  const tasks = useMemberTasks(threadRef);
  const host = speakers?.get(HOST_MEMBER);
  if (threadRef === null || members === null || speakers === null || host === undefined)
    return null;
  // A screen of a design is picked on the canvas or by its chip, so it alone needs no picker.
  if (members.list.every(({ key, screen }) => key === HOST_MEMBER || screen !== undefined))
    return null;
  const hostModel = memberKeyOf(host.member);
  // The host's own model by name is the host, so another conversation with it has only its chip.
  const others = [...speakers.values()].filter(
    ({ member }) =>
      member.key !== HOST_MEMBER && member.key !== hostModel && member.screen === undefined,
  );
  const names = memberNames([...others, host]);
  const chips = new Map(threadContexts.map((record) => [record.contextId, record.threadId]));
  const read = (text: string) => draftRecipients(text, members, chips);

  const menuItems: ComposerRecipients["menuItems"] = (trigger, items) => {
    if (trigger?.kind !== "path") return items;
    const query = splitFreshQuery(trigger.query);
    const before = prompt.slice(0, trigger.rangeStart);
    const opening = read(before);
    const leads = /^\s*(?:[,，、&]|和|跟|与|and)?\s*$/iu.test(before.slice(opening.end));
    const taken = new Set(leads ? opening.named.map((recipient) => recipient.key) : []);
    const found = names.flatMap(({ member, names }): ComposerCommandItem[] => {
      const speaker = speakers.get(member.key)!;
      const matches =
        memberMatches(names, query.name) || memberMatches([speaker.name.toLowerCase()], query.name);
      if (taken.has(member.key) || !matches || speaker.provider === undefined) return [];
      const working = tasks.some(
        (task) => task.threadId === member.currentThreadId && task.phase === "working",
      );
      const item = {
        type: "model" as const,
        instanceId: ProviderInstanceId.make(member.instanceId),
        model: member.model,
        driverKind: speaker.provider.driverKind,
        providerDisplayName: speaker.provider.displayName,
        acpRegistryAgentId: speaker.provider.acpRegistryAgentId,
        acpRegistryIconUrl: speaker.provider.acpRegistryIconUrl,
        modelSearchText: foldSearchText(
          [
            speaker.name,
            member.model,
            speaker.provider.driverKind,
            speaker.provider.displayName,
            ...names,
          ].join(" "),
        ),
      };
      if (member.key === HOST_MEMBER)
        return query.fresh
          ? []
          : [
              {
                ...item,
                id: "member:host",
                label: speaker.name,
                description: gt`Main model, answers when you name no one`,
              },
            ];
      const fresh = {
        ...item,
        id: `member-new:${member.key}`,
        fresh: true,
        label: gt`New ${{ model: speaker.name }}`,
        description: gt`Won't remember your earlier conversation, good for a second look`,
      };
      return query.fresh
        ? [fresh]
        : [
            {
              ...item,
              id: `member:${member.key}`,
              label: speaker.name,
              description: working
                ? gt`Still working on your last message`
                : gt`Picks up where you left off`,
            },
            fresh,
          ];
    });
    const listed = new Set(names.map(({ member }) => memberKeyOf(member)));
    return [
      ...found,
      ...items.filter((item) => item.type !== "model" || !listed.has(memberKeyOf(item))),
    ];
  };

  return {
    threadRef,
    host,
    others,
    draft: read(prompt),
    triggerAt: (text, caret) => memberMentionTrigger(text, caret, names),
    menuItems,
    typedEdit: (text, caret) => typedMentionEdit(text, caret, names, read(text).end),
  };
}
