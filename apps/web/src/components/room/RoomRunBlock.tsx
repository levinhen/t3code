import type {
  RoomTimelineEntry,
  RoomTimelineMessage,
} from "@t3tools/client-runtime/state/room-timeline";
import {
  deriveTurnRepositoryChanges,
  turnChanges,
} from "@t3tools/client-runtime/state/thread-repositories";
import {
  type EnvironmentId,
  type OrchestrationV2ThreadProjection,
  type RunId,
  type ThreadId,
  roomDeliveryIdOfMessage,
} from "@t3tools/contracts";
import { shouldPreserveAssistantLineBreaks } from "@t3tools/shared/assistantInsights";
import { Link } from "@tanstack/react-router";
import { part, plural, T, useGT } from "gt-react";
import { ChevronRightIcon, ExternalLinkIcon, PanelRightIcon } from "lucide-react";
import { type ReactNode, useState } from "react";

import { cn } from "~/lib/utils";
import { orchestrationEnvironment } from "../../state/orchestration";
import ChatMarkdown from "../ChatMarkdown";
import { DiffStatLabel } from "../chat/DiffStatLabel";
import { INLINE_TIMELINE_CLASS_NAME, ReadOnlyThreadTimeline } from "../chat/ReadOnlyThreadTimeline";
import { MESSAGE_HEADING_LEVEL } from "../chat/TimelineRowParts";
import type { TurnItemSource } from "../chat/timelineRowContext";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import type { RoomSpeaker } from "./room.logic";
import { RoomSpeakerGroup } from "./RoomSpeaker";

type RunEntry = Extract<RoomTimelineEntry, { readonly type: "run" }>;

const TOOL_TYPES: ReadonlySet<string> = new Set([
  "command_execution",
  "file_change",
  "file_search",
  "dynamic_tool",
  "web_search",
  "subagent",
]);

export const ignore = () => {};
// One shared map: the timeline re-derives (and re-renders) whenever this map's identity changes.
const NO_ATTACHMENT_URLS: ReadonlyMap<string, string> = new Map();
export const noAttachmentUrls = () => NO_ATTACHMENT_URLS;
const turnItemSources = new Map<EnvironmentId, TurnItemSource>();
/** One per environment, so the expanded timeline keeps a stable source between renders. */
export function turnItemSourceFor(environmentId: EnvironmentId): TurnItemSource {
  let source = turnItemSources.get(environmentId);
  if (source === undefined) {
    source = { detail: (input) => orchestrationEnvironment.turnItem({ environmentId, input }) };
    turnItemSources.set(environmentId, source);
  }
  return source;
}

type ProjectedItem = OrchestrationV2ThreadProjection["visibleTurnItems"][number];

/**
 * The part of a member's thread one run made, without the room message that started it or the
 * final message the block already shows.
 */
function runProjection(
  projection: OrchestrationV2ThreadProjection,
  entry: RunEntry,
  shown: ProjectedItem | undefined,
): OrchestrationV2ThreadProjection {
  return {
    ...projection,
    runs: projection.runs.filter((run) => run.id === entry.run.id),
    visibleTurnItems: projection.visibleTurnItems.filter(
      (projected) =>
        projected !== shown &&
        projected.item.runId === entry.run.id &&
        !(
          projected.item.type === "user_message" &&
          roomDeliveryIdOfMessage(projected.item.messageId) !== null
        ),
    ),
  };
}

/** What a run changed, from its checkpoint, which lands a moment after the run ends. */
function runChanges(projection: OrchestrationV2ThreadProjection, runId: RunId) {
  const checkpoints = projection.checkpoints.filter(
    (checkpoint) => checkpoint.runId === runId && checkpoint.appRunOrdinal !== null,
  );
  const checkpoint = checkpoints.at(-1);
  if (checkpoint === undefined) return null;
  const repositories = deriveTurnRepositoryChanges({
    checkpoints,
    checkpointScopes: projection.checkpointScopes,
  }).get(runId);
  const { totals } = turnChanges({
    files: checkpoint.status === "ready" ? checkpoint.files : [],
    ...(checkpoint.status === "ready" && checkpoint.filesTotal !== undefined
      ? { filesTotal: checkpoint.filesTotal }
      : {}),
    ...(repositories === undefined ? {} : { repositories }),
  });
  return totals.count === 0 ? null : totals;
}

/**
 * One member's run with the room messages it posted. Its final message is the member's reply to
 * the user and shows in full; the work before it folds to a line that opens as the member's thread
 * shows it. Only the user sees a run: members see each other only through room messages.
 */
export function RoomRunBlock(props: {
  readonly environmentId: EnvironmentId;
  readonly entry: RunEntry;
  readonly projection: OrchestrationV2ThreadProjection | null;
  readonly speaker: RoomSpeaker;
  readonly onMention: (() => void) | undefined;
  readonly renderPost: (post: RoomTimelineMessage) => ReactNode;
  /** Opens the member's whole thread beside the room. */
  readonly onShowBeside: (threadId: ThreadId) => void;
}) {
  const { entry, projection } = props;
  const gt = useGT();
  const [expanded, setExpanded] = useState(false);
  const items = (projection?.visibleTurnItems ?? []).filter(
    ({ item }) => item.runId === entry.run.id,
  );
  const toolCount = items.filter(({ item }) => TOOL_TYPES.has(item.type)).length;
  const changes = projection === null ? null : runChanges(projection, entry.run.id);
  const latest = items
    .filter(({ item }) => item.type === "assistant_message" && item.text.length > 0)
    .at(-1);
  const latestText = latest?.item.type === "assistant_message" ? latest.item.text : undefined;
  const running =
    entry.run.status === "running" ||
    entry.run.status === "starting" ||
    entry.run.status === "preparing" ||
    entry.run.status === "waiting";
  // While the run works its latest text is progress, not yet its reply.
  const reply = running ? undefined : latest;
  const replyText = running ? undefined : latestText;
  const statusLabel = running
    ? gt({ context: "a room member's run in progress" })`working`
    : entry.run.status === "completed"
      ? gt({ context: "a room member's finished run" })`done`
      : entry.run.status === "interrupted" || entry.run.status === "cancelled"
        ? gt({ context: "a room member's run the user stopped" })`stopped`
        : entry.run.status === "failed"
          ? gt({ context: "a room member's run" })`failed`
          : entry.run.status;
  return (
    <RoomSpeakerGroup speaker={props.speaker} onMention={props.onMention}>
      <div
        className={cn(
          "max-w-[85%] rounded-xl border border-dashed bg-muted/30 text-xs text-muted-foreground",
          running && "border-info/40",
        )}
        data-room-run={entry.run.id}
      >
        <div className="flex min-w-0 items-center gap-1.5 px-2 py-1.5">
          <Button
            size="icon-xs"
            variant="ghost-muted"
            aria-expanded={expanded}
            aria-label={expanded ? gt`Hide this run` : gt`Show this run`}
            onClick={() => setExpanded((current) => !current)}
          >
            <ChevronRightIcon
              aria-hidden
              className={cn(
                "transition-transform motion-reduce:transition-none",
                expanded && "rotate-90",
              )}
            />
          </Button>
          <span>{statusLabel}</span>
          {toolCount > 0 ? (
            <span>
              ·{" "}
              {gt`${plural(
                { count: toolCount },
                { "=1": "1 step", other: part`${{ count: toolCount }} steps` },
              )}`}
            </span>
          ) : null}
          {changes === null ? null : (
            <span className="inline-flex items-center gap-1" data-testid="room-run-changes">
              ·{" "}
              {gt`${plural(
                { count: changes.count },
                {
                  one: part`${{ count: changes.count }} file`,
                  other: part`${{ count: changes.count }} files`,
                },
              )}`}
              <DiffStatLabel
                additions={changes.additions}
                deletions={changes.deletions}
                layout="inline"
              />
            </span>
          )}
          {entry.forRoom ? null : (
            <Badge variant="secondary">
              <T context="a member's run the user started in its own thread">Private</T>
            </Badge>
          )}
          <span className="flex shrink-0 items-center gap-2 ps-3">
            <button
              type="button"
              // The pane needs a wide window, as the roster does; narrow ones open the thread.
              className="hidden items-center gap-1 hover:text-foreground lg:inline-flex"
              onClick={() => props.onShowBeside(entry.threadId)}
            >
              <PanelRightIcon aria-hidden className="size-3" />
              <T>Show beside</T>
            </button>
            <Link
              to="/$environmentId/$threadId"
              params={{ environmentId: props.environmentId, threadId: entry.threadId }}
              className="inline-flex items-center gap-1 hover:text-foreground"
            >
              <T>Open thread</T>
              <ExternalLinkIcon aria-hidden className="size-3" />
            </Link>
          </span>
        </div>
        {!expanded && running && latestText !== undefined ? (
          <p className="line-clamp-2 px-8 pb-2">{latestText}</p>
        ) : null}
        {expanded && projection === null ? (
          <p className="px-8 pb-2">
            <T>This run's thread is not loaded. Open the thread to see it.</T>
          </p>
        ) : null}
      </div>
      {expanded && projection !== null ? (
        // The timeline sizes to the run and scrolls past a cap, so a short run leaves no gap. It
        // keeps the panel's inset rather than a whole thread's side gutters.
        <div
          className={cn(
            "w-full max-w-[85%] rounded-xl border bg-background [&_.messages-timeline-scroll]:px-3",
            INLINE_TIMELINE_CLASS_NAME,
          )}
        >
          <p className="px-3 pt-2 text-xs text-muted-foreground">
            <T>Only you see this run; other members see only what is posted here.</T>
          </p>
          <ReadOnlyThreadTimeline
            threadKey={`room-run-${entry.run.id}`}
            projection={runProjection(projection, entry, reply)}
            historyControls={undefined}
            openWork
            turnItemSource={turnItemSourceFor(props.environmentId)}
            attachmentUrls={noAttachmentUrls}
            onImageExpand={ignore}
            onFileOpen={ignore}
            renderHtmlRender={() => null}
          >
            {() => null}
          </ReadOnlyThreadTimeline>
        </div>
      ) : null}
      {entry.posts.map(props.renderPost)}
      {replyText === undefined ? null : (
        <div className="max-w-[85%] rounded-2xl rounded-bl-md border bg-card px-3 py-2 text-sm">
          <ChatMarkdown
            text={replyText}
            cwd={undefined}
            environmentId={props.environmentId}
            lineBreaks={shouldPreserveAssistantLineBreaks(replyText)}
            headingLevelOffset={MESSAGE_HEADING_LEVEL}
          />
        </div>
      )}
    </RoomSpeakerGroup>
  );
}
