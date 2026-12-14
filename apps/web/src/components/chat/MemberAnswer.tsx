import { useAtomValue } from "@effect/atom-react";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentId, OrchestrationV2TurnItem } from "@t3tools/contracts";
import { shouldPreserveAssistantLineBreaks } from "@t3tools/shared/assistantInsights";
import { T, useGT } from "gt-react";
import { ReplyIcon } from "lucide-react";
import { use, type ReactNode } from "react";

import { environmentThreadDetails } from "../../state/threads";
import ChatMarkdown from "../ChatMarkdown";
import { Button } from "../ui/button";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { TimelineRowCtx } from "./timelineRowContext";
import { MESSAGE_HEADING_LEVEL } from "./TimelineRowParts";

type SubagentItem = Extract<OrchestrationV2TurnItem, { readonly type: "subagent" }>;

/** A subthread the user started with a leading model chip: its answer reads as a message. */
export function isMemberAnswerItem(item: SubagentItem): boolean {
  return item.runId === null && item.origin === "app_owned" && item.childThreadId !== null;
}

/** The subthread's row, then its final answer in full and a Reply that continues that thread. */
export function MemberAnswer(props: {
  readonly item: SubagentItem;
  readonly environmentId: EnvironmentId;
  readonly children: ReactNode;
}) {
  const { item } = props;
  const ctx = use(TimelineRowCtx);
  const gt = useGT();
  const agent = useAtomValue(
    environmentThreadDetails.threadAtom(scopeThreadRef(props.environmentId, item.threadId)),
    (thread) => thread?.projection.subagents.find((agent) => agent.id === item.subagentId) ?? null,
  );
  const status = agent?.status ?? item.status;
  const result = status === "completed" ? (agent?.result ?? item.result)?.trim() : undefined;
  const childThreadId = item.childThreadId;
  const speaker = agent?.model ?? item.title ?? "";
  const reply =
    ctx.onAddressThread === undefined || childThreadId === null
      ? undefined
      : () => ctx.onAddressThread?.(childThreadId, speaker);
  return (
    <div className="min-w-0" data-member-answer="">
      {props.children}
      {result ? (
        <div className="min-w-0 pr-2 pb-1 pl-9" data-thread-find-text="true">
          <ChatMarkdown
            text={result}
            cwd={ctx.markdownCwd}
            threadRef={ctx.threadRef ?? undefined}
            lineBreaks={shouldPreserveAssistantLineBreaks(result)}
            skills={ctx.skills}
            headingLevelOffset={MESSAGE_HEADING_LEVEL}
            onImageExpand={ctx.onImageExpand}
          />
          {reply ? (
            <div className="mt-1 flex">
              <SharedTooltipTrigger
                render={
                  <Button
                    type="button"
                    size="xs"
                    variant="ghost-muted"
                    onClick={reply}
                    aria-label={gt`Reply to ${{ model: speaker }}`}
                  />
                }
                label={<T>Continue this conversation; a leading @model starts a new one</T>}
              >
                <ReplyIcon className="size-3" />
              </SharedTooltipTrigger>
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
