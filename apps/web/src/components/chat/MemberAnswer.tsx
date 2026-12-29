import { useAtomValue } from "@effect/atom-react";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { projectedSubagentsToRuntime } from "@t3tools/client-runtime/state/subagentRuntime";
import { deriveRunTurnUsageMap } from "@t3tools/client-runtime/state/turn-usage";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { isOrchestrationV2WorkActive, type OrchestrationV2ThreadProjection, type OrchestrationV2TurnItem } from "@t3tools/contracts/orchestrationV2";
import { shouldPreserveAssistantLineBreaks } from "@t3tools/shared/assistantInsights";
import * as DateTime from "effect/DateTime";
import { part, plural, T, useGT, useMessages } from "gt-react";
import { ChevronDownIcon, ChevronRightIcon, ReplyIcon, SquareIcon } from "lucide-react";
import { type ReactNode, use, useState } from "react";

import { captureAssistantMessageOpening } from "~/lib/assistantTextSelection";
import { responseContextRecord } from "~/lib/composerContextRecords";
import { useThreadMembers } from "~/state/threadMembers";
import { useAtomCommand } from "~/state/use-atom-command";
import { cn } from "~/lib/utils";
import { orchestrationEnvironment } from "../../state/orchestration";
import { environmentThreadDetails, threadEnvironment } from "../../state/threads";
import ChatMarkdown from "../ChatMarkdown";
import {
  type MemberRun,
  memberActionLabel,
  memberRunFor,
  memberRunProjection,
} from "../threadChat/memberRun";
import { ThreadChatTime, ThreadSpeakerName } from "../threadChat/ThreadChatRow";
import { useThreadSpeakers } from "../threadChat/threadSpeakers";
import { Button } from "../ui/button";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { AgentElapsed } from "./AgentElapsed";
import { TurnTokenUsageBadge } from "./ComposerThreadUsageBar";
import { INLINE_TIMELINE_CLASS_NAME, ReadOnlyThreadTimeline } from "./ReadOnlyThreadTimeline";
import { TimelineRowCtx, type TurnItemSource } from "./timelineRowContext";
import { MESSAGE_HEADING_LEVEL } from "./TimelineRowParts";

type SubagentItem = Extract<OrchestrationV2TurnItem, { readonly type: "subagent" }>;

const ignore = () => {};
// One shared map: the timeline re-derives (and re-renders) whenever this map's identity changes.
const NO_ATTACHMENT_URLS: ReadonlyMap<string, string> = new Map();
const noAttachmentUrls = () => NO_ATTACHMENT_URLS;
const turnItemSources = new Map<EnvironmentId, TurnItemSource>();
/** One per environment, so the expanded timeline keeps a stable source between renders. */
function turnItemSourceFor(environmentId: EnvironmentId): TurnItemSource {
  let source = turnItemSources.get(environmentId);
  if (source === undefined) {
    source = { detail: (input) => orchestrationEnvironment.turnItem({ environmentId, input }) };
    turnItemSources.set(environmentId, source);
  }
  return source;
}

/** Everything the member did for this answer, as its own thread shows it. */
function MemberWork(props: {
  readonly environmentId: EnvironmentId;
  readonly childThreadId: ThreadId;
  readonly projection: OrchestrationV2ThreadProjection;
  readonly work: MemberRun;
}) {
  const ctx = use(TimelineRowCtx);
  return (
    <div
      className={cn(
        "mb-2 rounded-xl bg-(--thread-chat-inset,var(--muted)) [&_.messages-timeline-scroll]:px-2",
        INLINE_TIMELINE_CLASS_NAME,
      )}
      data-member-work=""
    >
      <ReadOnlyThreadTimeline
        threadKey={`member-run-${props.work.run.id}`}
        threadRef={scopeThreadRef(props.environmentId, props.childThreadId)}
        projection={memberRunProjection(props.projection, props.work)}
        historyControls={undefined}
        openWork
        turnItemSource={turnItemSourceFor(props.environmentId)}
        attachmentUrls={noAttachmentUrls}
        onImageExpand={ctx.onImageExpand}
        onFileOpen={ignore}
        renderHtmlRender={() => null}
      >
        {() => null}
      </ReadOnlyThreadTimeline>
    </div>
  );
}

/** Nothing to name yet. The dots hold still: a repainting animation would run for a whole turn. */
function PendingDots() {
  return (
    <span aria-hidden className="inline-flex items-center gap-1 py-2">
      <span className="size-1.5 rounded-full bg-muted-foreground/70" />
      <span className="size-1.5 rounded-full bg-muted-foreground/50" />
      <span className="size-1.5 rounded-full bg-muted-foreground/30" />
    </span>
  );
}

/**
 * What a model the user addressed says back, as a message of its own: its name, the work behind it
 * folded to one line that opens every tool call, and the answer. `children` is the row that shows
 * the task's state, for when it needs the user or did not finish.
 */
export function MemberAnswer(props: {
  readonly item: SubagentItem;
  readonly childThreadId: ThreadId;
  readonly environmentId: EnvironmentId;
  readonly children: ReactNode;
}) {
  const { item, childThreadId, environmentId } = props;
  const ctx = use(TimelineRowCtx);
  const gt = useGT();
  const m = useMessages();
  const parentRef = scopeThreadRef(environmentId, item.threadId);
  const agent = useAtomValue(
    environmentThreadDetails.threadAtom(parentRef),
    (thread) => thread?.projection.subagents.find((agent) => agent.id === item.subagentId) ?? null,
  );
  const projection = useAtomValue(
    environmentThreadDetails.threadAtom(scopeThreadRef(environmentId, childThreadId)),
    (thread) => thread?.projection ?? null,
  );
  const members = useThreadMembers(parentRef);
  const memberKey = members?.keyByThread.get(childThreadId);
  const speaker = useThreadSpeakers(parentRef)?.get(memberKey ?? "");
  const interrupt = useAtomCommand(threadEnvironment.interruptTurn);
  const { expandedEntries } = ctx.workGroupViewState;
  const [expanded, setExpanded] = useState(() => expandedEntries.has(item.id));
  const toggle = () => {
    ctx.onToggleWorkEntry(item.id);
    if (expanded) expandedEntries.delete(item.id);
    else expandedEntries.add(item.id);
    setExpanded(!expanded);
  };

  const status = agent?.status ?? item.status;
  const active = isOrchestrationV2WorkActive(status);
  const needsUser = ctx.subagentRequests?.has(childThreadId) === true;
  const work = memberRunFor(projection, item.subagentId);
  const memberTurnUsage =
    !active && projection !== null && work !== null
      ? deriveRunTurnUsageMap(projection, projection.visibleTurnItems).get(work.run.id)
      : undefined;
  const action =
    active && work !== null ? memberActionLabel(work.items, ctx.workspaceRoot, m) : null;
  const answer = active
    ? work?.text?.text.trim()
    : status === "completed"
      ? (agent?.result ?? item.result)?.trim()
      : undefined;
  const name = speaker?.name ?? agent?.model ?? item.title ?? "";
  const canOpen = projection !== null && work !== null && work.steps > 0;
  const Chevron = expanded ? ChevronDownIcon : ChevronRightIcon;
  const steps =
    work === null || work.steps === 0
      ? null
      : gt`${plural(
          { count: work.steps },
          { one: "1 step", other: part`${{ count: work.steps }} steps` },
        )}`;
  const line = (
    <>
      {active ? (
        <span className="min-w-0 truncate">{action ?? <T>Working</T>}</span>
      ) : agent ? (
        <span>
          <T>
            Worked for{" "}
            <AgentElapsed
              environmentId={environmentId}
              agent={projectedSubagentsToRuntime([agent])[0]!}
            />
          </T>
        </span>
      ) : null}
      {steps === null ? null : <span className="shrink-0">· {steps}</span>}
    </>
  );
  const reply =
    ctx.onAddressThread === undefined
      ? undefined
      : () => {
          ctx.onAddressThread?.(childThreadId, name);
          const quoted = work?.text;
          const opening = quoted ? captureAssistantMessageOpening(null, quoted.text) : null;
          if (!quoted || !opening) return;
          ctx.onReplyToResponse?.(
            responseContextRecord({
              citation: {
                version: 1,
                environmentId,
                threadId: childThreadId,
                messageId: quoted.messageId,
                ...opening,
              },
              itemId: quoted.id,
              subagents: [],
            }),
          );
        };

  return (
    <div className="min-w-0" data-member-answer={item.subagentId}>
      <ThreadSpeakerName
        name={name}
        tone={speaker?.tone ?? null}
        note={
          speaker !== undefined && speaker.member.threadIds[0] !== childThreadId ? (
            <T context="a model asked again as a new one, on its messages">
              new, without the earlier conversation
            </T>
          ) : null
        }
      />
      {needsUser || (!active && status !== "completed") ? props.children : null}
      <div className="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
        {canOpen ? (
          <button
            type="button"
            aria-expanded={expanded}
            data-scroll-anchor-ignore
            onClick={toggle}
            className="flex min-h-6 min-w-0 cursor-pointer select-none items-center gap-1 rounded-md hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
          >
            {line}
            <Chevron aria-hidden className="size-3.5 shrink-0" />
          </button>
        ) : active && action === null && !answer ? (
          <PendingDots />
        ) : (
          <span className="flex min-h-6 min-w-0 items-center gap-1">{line}</span>
        )}
        {active && ctx.onAddressThread !== undefined ? (
          <Button
            size="xs"
            variant="ghost-muted"
            className="ms-auto"
            aria-label={gt`Stop ${{ model: name }}`}
            onClick={() => void interrupt({ environmentId, input: { threadId: childThreadId } })}
          >
            <SquareIcon aria-hidden className="size-3" />
            <T>Stop</T>
          </Button>
        ) : null}
      </div>
      {expanded && canOpen ? (
        <MemberWork
          environmentId={environmentId}
          childThreadId={childThreadId}
          projection={projection}
          work={work}
        />
      ) : null}
      {answer ? (
        <div className="min-w-0" data-thread-find-text="true">
          <ChatMarkdown
            text={answer}
            cwd={ctx.markdownCwd}
            threadRef={ctx.threadRef ?? undefined}
            lineBreaks={shouldPreserveAssistantLineBreaks(answer)}
            isStreaming={active}
            skills={ctx.skills}
            headingLevelOffset={MESSAGE_HEADING_LEVEL}
            onImageExpand={ctx.onImageExpand}
          />
        </div>
      ) : null}
      {active ? null : (
        <div className="flex min-h-6 items-center gap-2 pt-1">
          {answer && reply ? (
            <SharedTooltipTrigger
              render={
                <Button
                  type="button"
                  size="xs"
                  variant="secondary"
                  onClick={reply}
                  aria-label={gt`Reply to ${{ model: name }}`}
                />
              }
              label={<T>Continue this conversation and quote this answer</T>}
            >
              <ReplyIcon className="size-3" />
              <T context="a button that continues the conversation with one model">Follow up</T>
            </SharedTooltipTrigger>
          ) : null}
          {memberTurnUsage ? <TurnTokenUsageBadge usage={memberTurnUsage} /> : null}
          {agent?.completedAt ? (
            <ThreadChatTime at={DateTime.formatIso(agent.completedAt)} />
          ) : null}
        </div>
      )}
    </div>
  );
}
