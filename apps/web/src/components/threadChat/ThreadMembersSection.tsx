import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { part, plural, T, useGT, Var } from "gt-react";
import { UsersRoundIcon, XIcon } from "lucide-react";
import type { ReactNode } from "react";

import { useFormattingLocale } from "~/i18n/I18nProvider";
import { contextWindowTone, formatContextWindowTokens } from "~/lib/contextWindow";
import { cn } from "~/lib/utils";
import { useRightPanelStore } from "~/rightPanelStore";
import {
  showThreadMembers,
  useMemberStatus,
  useThreadMemberFilter,
  useUnseenAnswers,
} from "~/state/threadMembers";
import { ThreadDetailsSection } from "../chat/ThreadDetailsSection";
import { RoomAvatar, roomNameColor } from "../room/RoomSpeaker";
import { Button } from "../ui/button";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { HOST_MEMBER, type ThreadMemberKey } from "./threadChat.logic";
import { type ThreadSpeaker, useThreadSpeakers } from "./threadSpeakers";
import { useMemberStateLabel } from "./useMemberStateLabel";

const PICK_CLASS_NAME =
  "min-w-0 cursor-pointer truncate text-start font-semibold outline-none after:absolute after:inset-0 after:rounded-lg focus-visible:after:ring-2 focus-visible:after:ring-inset focus-visible:after:ring-ring";
const ROW_CLASS_NAME =
  "relative grid grid-cols-[--spacing(8)_minmax(0,1fr)] items-center gap-x-2.5 rounded-lg px-2.5";
const ROW_HOVER_CLASS_NAME = "hover:bg-black/[0.035] dark:hover:bg-white/[0.08]";

/** Colored by the member the text around it belongs to. */
export function UnseenAnswerCount(props: { readonly count: number }) {
  return (
    <span className="min-w-4 shrink-0 rounded-full bg-current px-1 text-center text-2xs leading-4 font-semibold tabular-nums">
      <span className="text-background">{props.count}</span>
    </span>
  );
}

/** An earlier conversation with the model that still runs after the user asked for a new one. */
function EarlierWork(props: { readonly threadRef: ScopedThreadRef }) {
  const status = useMemberStatus(props.threadRef);
  const state = useMemberStateLabel(props.threadRef, status);
  if (status === null || status.phase === "idle") return null;
  return (
    <p className="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
      <span className="min-w-0 truncate">
        <T context="an earlier conversation with the same model, still running">
          Earlier one: <Var>{state}</Var>
        </T>
      </span>
      {status.usedPercent === null ? null : (
        <span className="ms-auto shrink-0 tabular-nums">{status.usedPercent}%</span>
      )}
    </p>
  );
}

function MemberRow(props: {
  readonly threadRef: ScopedThreadRef;
  readonly speaker: ThreadSpeaker;
  readonly shown: ReadonlyArray<ThreadMemberKey> | null;
  readonly unseen: number;
  readonly onShow: (keys: ReadonlyArray<ThreadMemberKey>) => void;
}) {
  const { threadRef, speaker, shown, unseen } = props;
  const { member, name } = speaker;
  const gt = useGT();
  const locale = useFormattingLocale();
  const host = member.key === HOST_MEMBER;
  const currentId = member.currentThreadId ?? member.threadIds.at(-1);
  const status = useMemberStatus(
    host || currentId === undefined
      ? threadRef
      : scopeThreadRef(threadRef.environmentId, currentId),
  );
  const state = useMemberStateLabel(threadRef, status);
  const selected = shown?.includes(member.key) === true;
  const used = status?.usedPercent ?? null;
  const tone = used === null ? null : contextWindowTone(used);
  const tokens =
    status === null || status.usedTokens === null
      ? null
      : status.limit === null
        ? formatContextWindowTokens(status.usedTokens, locale)
        : `${formatContextWindowTokens(status.usedTokens, locale)}/${formatContextWindowTokens(status.limit, locale)}`;
  const label = [
    gt`Only show ${{ model: name }}`,
    state,
    used === null ? "" : gt`${{ used }}% of context used`,
    unseen === 0
      ? ""
      : gt`${plural(
          { count: unseen },
          { one: "1 new answer", other: part`${{ count: unseen }} new answers` },
        )}`,
  ]
    .filter((text) => text !== "")
    .join(", ");
  return (
    <li
      className={cn(
        ROW_CLASS_NAME,
        "py-1.5",
        roomNameColor(speaker),
        selected ? "bg-current/12" : ROW_HOVER_CLASS_NAME,
      )}
      data-thread-member={member.key}
    >
      <RoomAvatar speaker={speaker} className="mt-0.5 self-start" />
      <div className="min-w-0">
        <div className="flex min-w-0 items-center gap-1.5 text-sm leading-5">
          <button
            type="button"
            aria-pressed={selected}
            aria-label={label}
            className={PICK_CLASS_NAME}
            onClick={() => props.onShow(selected && shown.length === 1 ? [] : [member.key])}
          >
            {name}
          </button>
          {host ? (
            <span className="shrink-0 text-xs text-muted-foreground">
              <T context="the thread's own model among several, on its messages">main</T>
            </span>
          ) : null}
          {unseen === 0 ? null : <UnseenAnswerCount count={unseen} />}
          {shown === null || selected ? null : (
            // Above the row's own button, which covers the row.
            <span className="relative z-1 flex">
              <Button
                size="micro"
                variant="secondary"
                aria-label={gt`Also show ${{ model: name }}`}
                onClick={() => props.onShow([...shown, member.key])}
              >
                <T context="a button that adds one model to those being shown">Also show</T>
              </Button>
            </span>
          )}
          {used === null ? null : (
            <span
              className={cn(
                "ms-auto shrink-0 font-semibold tabular-nums",
                tone === "error"
                  ? "text-destructive-foreground"
                  : tone === "warning"
                    ? "text-warning-foreground"
                    : "text-foreground",
              )}
            >
              {used}%
            </span>
          )}
        </div>
        <div className="flex min-w-0 items-center gap-1.5 text-xs">
          {status === null || status.phase === "idle" ? null : (
            <span aria-hidden className="size-1.5 shrink-0 rounded-full bg-current" />
          )}
          <span className="min-w-0 truncate text-muted-foreground">{state}</span>
          {tokens === null ? null : (
            <span className="ms-auto shrink-0 text-muted-foreground tabular-nums">{tokens}</span>
          )}
        </div>
        {used === null ? null : (
          <div className="my-1 h-1 overflow-hidden rounded-full bg-muted-foreground/20 forced-colors:outline">
            <div
              className={cn(
                "h-full min-w-1 rounded-full forced-colors:bg-[Highlight]",
                tone === "error" ? "bg-error" : tone === "warning" ? "bg-warning" : "bg-current",
              )}
              style={{ width: `${used}%` }}
            />
          </div>
        )}
        {member.threadIds.map((threadId) =>
          threadId === currentId ? null : (
            <EarlierWork
              key={threadId}
              threadRef={scopeThreadRef(threadRef.environmentId, threadId)}
            />
          ),
        )}
      </div>
    </li>
  );
}

/**
 * Every model the user talks to in the thread, what it is doing and how full its context is.
 * Picking one shows only its conversation; it never changes who a message goes to.
 */
export function ThreadMembersSection(props: { readonly threadRef: ScopedThreadRef }): ReactNode {
  const { threadRef } = props;
  const gt = useGT();
  const speakers = useThreadSpeakers(threadRef);
  const filter = useThreadMemberFilter(threadRef);
  const unseen = useUnseenAnswers(threadRef);
  if (speakers === null) return null;
  const show = (keys: ReadonlyArray<ThreadMemberKey>) => {
    showThreadMembers(threadRef, keys);
    // The card covers the conversation when it opens over it.
    useRightPanelStore.getState().setThreadPanelOpen(threadRef, "popover", false);
  };
  return (
    <ThreadDetailsSection
      headingId="thread-details-models-heading"
      title={gt`Models`}
      actions={
        <span className="px-1 text-2xs font-medium text-muted-foreground">
          <T context="column of context window shares in a list of models">Context</T>
        </span>
      }
    >
      <ul className="grid gap-0.5" data-thread-details-members>
        <li
          className={cn(
            ROW_CLASS_NAME,
            "h-8",
            filter === null ? "bg-black/[0.05] dark:bg-white/[0.08]" : ROW_HOVER_CLASS_NAME,
          )}
        >
          <UsersRoundIcon
            aria-hidden
            className="size-4 justify-self-center text-muted-foreground"
          />
          <button
            type="button"
            aria-pressed={filter === null}
            className={cn(PICK_CLASS_NAME, "text-sm")}
            onClick={() => show([])}
          >
            <T context="shows every model's messages">Everyone</T>
          </button>
        </li>
        {[...speakers].map(([key, speaker]) => (
          <MemberRow
            key={key}
            threadRef={threadRef}
            speaker={speaker}
            shown={filter?.shown ?? null}
            unseen={unseen.get(key) ?? 0}
            onShow={show}
          />
        ))}
      </ul>
    </ThreadDetailsSection>
  );
}

function OnlyState(props: { readonly threadRef: ScopedThreadRef }) {
  const state = useMemberStateLabel(props.threadRef, useMemberStatus(props.threadRef));
  return state === "" ? null : <>: {state}</>;
}

/** Beside the thread's title: who is in it, or whose messages it is showing and what they do. */
export function ThreadMembersSummary(props: {
  readonly threadRef: ScopedThreadRef;
  /** The open details card already names everyone. */
  readonly namesShown: boolean;
  readonly onOpenDetails: () => void;
}): ReactNode {
  const { threadRef } = props;
  const gt = useGT();
  const locale = useFormattingLocale();
  const speakers = useThreadSpeakers(threadRef);
  const filter = useThreadMemberFilter(threadRef);
  if (speakers === null) return null;
  const list = new Intl.ListFormat(locale, { style: "short", type: "conjunction" });
  if (filter === null) {
    if (props.namesShown) return null;
    return (
      <SharedTooltipTrigger
        render={
          <button
            type="button"
            className="min-w-0 shrink-[4] cursor-pointer truncate rounded-sm text-xs text-muted-foreground max-sm:hidden hover:text-foreground focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
            onClick={props.onOpenDetails}
          />
        }
        label={gt`Models in this thread`}
      >
        {list.format([...speakers.values()].map((speaker) => speaker.name))}
      </SharedTooltipTrigger>
    );
  }
  const shown = filter.shown.flatMap((key) => speakers.get(key) ?? []);
  const names = list.format(shown.map((speaker) => speaker.name));
  const only = shown.length === 1 ? shown[0]!.member : null;
  const onlyThreadId = only?.currentThreadId ?? only?.threadIds.at(-1);
  return (
    <span className="flex min-w-0 shrink-[2] items-center gap-1 text-xs text-muted-foreground max-sm:me-3">
      <span className="min-w-0 truncate">
        <span className="font-semibold text-foreground">
          <span className="sm:hidden">{names}</span>
          <span className="max-sm:hidden">{gt`Only ${{ models: names }}`}</span>
        </span>
        {only === null ? null : (
          <OnlyState
            threadRef={
              onlyThreadId === undefined
                ? threadRef
                : scopeThreadRef(threadRef.environmentId, onlyThreadId)
            }
          />
        )}
      </span>
      <Button size="micro" variant="ghost-muted" onClick={() => showThreadMembers(threadRef, [])}>
        <XIcon className="sm:hidden" />
        <span className="max-sm:sr-only">
          <T context="shows every model's messages again">Show everyone</T>
        </span>
      </Button>
    </span>
  );
}
