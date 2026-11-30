import type { RoomTimelineEntry } from "@t3tools/client-runtime/state/room-timeline";
import {
  type EnvironmentId,
  type OrchestrationV2ThreadProjection,
  roomDeliveryIdOfMessage,
} from "@t3tools/contracts";
import { Link } from "@tanstack/react-router";
import { T, useGT } from "gt-react";
import { ChevronRightIcon, ExternalLinkIcon } from "lucide-react";
import { useState } from "react";

import { cn } from "~/lib/utils";
import { orchestrationEnvironment } from "../../state/orchestration";
import { ReadOnlyThreadTimeline } from "../chat/ReadOnlyThreadTimeline";
import type { TurnItemSource } from "../chat/timelineRowContext";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";

type RunEntry = Extract<RoomTimelineEntry, { readonly type: "run" }>;

const TOOL_TYPES: ReadonlySet<string> = new Set([
  "command_execution",
  "file_change",
  "file_search",
  "dynamic_tool",
  "web_search",
  "subagent",
]);

const ignore = () => {};
const noAttachmentUrls = () => new Map<string, string>();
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

/** The part of a member's thread one run made, without the room message that started it. */
function runProjection(
  projection: OrchestrationV2ThreadProjection,
  entry: RunEntry,
): OrchestrationV2ThreadProjection {
  return {
    ...projection,
    runs: projection.runs.filter((run) => run.id === entry.run.id),
    visibleTurnItems: projection.visibleTurnItems.filter(
      ({ item }) =>
        item.runId === entry.run.id &&
        !(item.type === "user_message" && roomDeliveryIdOfMessage(item.messageId) !== null),
    ),
  };
}

/**
 * One member's run, folded to a line by default. Opened, it shows the run as the member's thread
 * does. Only the user sees it: members see each other only through room messages.
 */
export function RoomRunBlock(props: {
  readonly environmentId: EnvironmentId;
  readonly entry: RunEntry;
  readonly projection: OrchestrationV2ThreadProjection | null;
}) {
  const { entry, projection } = props;
  const gt = useGT();
  const [expanded, setExpanded] = useState(false);
  const items = (projection?.visibleTurnItems ?? []).filter(
    ({ item }) => item.runId === entry.run.id,
  );
  const toolCount = items.filter(({ item }) => TOOL_TYPES.has(item.type)).length;
  const latestText = items
    .flatMap(({ item }) =>
      item.type === "assistant_message" && item.text.length > 0 ? [item.text] : [],
    )
    .at(-1);
  const running =
    entry.run.status === "running" ||
    entry.run.status === "starting" ||
    entry.run.status === "preparing" ||
    entry.run.status === "waiting";
  const statusLabel = running
    ? gt("working", { $context: "a room member's run in progress" })
    : entry.run.status === "completed"
      ? gt("done", { $context: "a room member's finished run" })
      : entry.run.status === "interrupted" || entry.run.status === "cancelled"
        ? gt("stopped", { $context: "a room member's run the user stopped" })
        : entry.run.status === "failed"
          ? gt("failed", { $context: "a room member's run" })
          : entry.run.status;
  return (
    <div
      className={cn(
        "rounded-lg border border-dashed bg-muted/30 text-xs text-muted-foreground",
        running && "border-info/40",
      )}
      data-room-run={entry.run.id}
    >
      <div className="flex min-w-0 items-center gap-1.5 px-2 py-1.5">
        <Button
          size="icon-xs"
          variant="ghost-muted"
          aria-expanded={expanded}
          aria-label={expanded ? gt("Hide this run") : gt("Show this run")}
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
        <span className="font-medium text-foreground">{`@${entry.handle}`}</span>
        <span>· {statusLabel}</span>
        {toolCount > 0 ? (
          <span>
            · {gt("{count, plural, =1 {1 step} other {{count} steps}}", { count: toolCount })}
          </span>
        ) : null}
        {entry.forRoom ? null : (
          <Badge variant="secondary">
            <T context="a member's run the user started in its own thread">Private</T>
          </Badge>
        )}
        {entry.posted.map((seq) => (
          <span key={seq} className="shrink-0">
            {gt("→ posted #{seq}", { seq })}
          </span>
        ))}
        <span className="ms-auto shrink-0">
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
      {!expanded && latestText !== undefined ? (
        <p className="line-clamp-2 px-8 pb-2">{latestText}</p>
      ) : null}
      {expanded ? (
        projection === null ? (
          <p className="px-8 pb-2">
            <T>This run's thread is not loaded. Open the thread to see it.</T>
          </p>
        ) : (
          <div className="flex h-96 flex-col border-t bg-background" data-chat-canvas>
            <p className="border-b px-3 py-1 text-xs text-muted-foreground">
              <T>Only you see this run; other members see only room messages.</T>
            </p>
            <ReadOnlyThreadTimeline
              threadKey={`room-run-${entry.run.id}`}
              projection={runProjection(projection, entry)}
              historyControls={undefined}
              turnItemSource={turnItemSourceFor(props.environmentId)}
              attachmentUrls={noAttachmentUrls}
              onImageExpand={ignore}
              onFileOpen={ignore}
              renderHtmlRender={() => null}
            >
              {() => null}
            </ReadOnlyThreadTimeline>
          </div>
        )
      ) : null}
    </div>
  );
}
