import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  AuthOrchestrationOperateScope,
  type EnvironmentId,
  isListedThreadLineage,
  type TaskGroupId,
  type ThreadId,
} from "@t3tools/contracts";
import { Link } from "@tanstack/react-router";
import { T, useGT, useMessages } from "gt-react";
import { MegaphoneIcon, PencilIcon } from "lucide-react";
import { AsyncResult } from "effect/reactivity";
import { memo, useState } from "react";

import { type DraftId, useComposerDraftStore } from "~/composerDraftStore";
import { cn } from "~/lib/utils";
import { useQuietThreadShell } from "~/state/entities";
import { roomEnvironment, useRoom, useRoomNoticeDraft } from "~/state/rooms";
import { useEnvironmentScope } from "~/state/session";
import { type EnvironmentTaskGroupShell, useTaskGroups } from "~/state/taskGroups";
import { useOrchestrationCommand } from "~/state/use-orchestration-command";
import { ThreadDetailsControl } from "../chat/ThreadDetailsControl";
import { ThreadDetailsSection } from "../chat/ThreadDetailsSection";
import {
  THREAD_DETAILS_PANEL_ICON_CLASS,
  THREAD_DETAILS_PANEL_LABEL_CLASS,
} from "../chat/threadDetailsPanelStyles";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { RoomNoticeEditor } from "./RoomNoticeEditor";

/** The group whose notice the thread gets: its own or its draft's, and for a subagent its root's. */
function useNoticeTaskGroupId(
  environmentId: EnvironmentId,
  threadId: ThreadId,
  draftId: DraftId | undefined,
): TaskGroupId | null {
  const thread = useQuietThreadShell(scopeThreadRef(environmentId, threadId));
  const root = useQuietThreadShell(
    thread === null || isListedThreadLineage(thread.lineage)
      ? null
      : scopeThreadRef(environmentId, thread.lineage.rootThreadId),
  );
  const draftGroupId = useComposerDraftStore((store) =>
    draftId === undefined ? null : (store.draftThreadsByThreadKey[draftId]?.taskGroupId ?? null),
  );
  return thread?.taskGroupId ?? root?.taskGroupId ?? draftGroupId;
}

/**
 * The task group's notice in the thread details card, and the way to its board. Memoized: the
 * details card builds this element inside a render prop.
 */
export const ThreadNoticeSection = memo(function ThreadNoticeSection(props: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly draftId: DraftId | undefined;
  readonly compact: boolean;
}) {
  const { environmentId } = props;
  const groupId = useNoticeTaskGroupId(environmentId, props.threadId, props.draftId);
  const group = useTaskGroups().find(
    (candidate) => candidate.environmentId === environmentId && candidate.id === groupId,
  );
  // Threads stop getting a closed board's notice; the group's menu still opens it.
  if (group === undefined || group.archivedAt !== null || group.room?.status !== "open") {
    return null;
  }
  return <OpenNoticeSection key={group.id} group={group} compact={props.compact} />;
});

function OpenNoticeSection(props: {
  readonly group: EnvironmentTaskGroupShell;
  readonly compact: boolean;
}) {
  const { environmentId, id: roomId, room: roomShell } = props.group;
  const gt = useGT();
  const m = useMessages();
  const result = useRoom(environmentId, roomId);
  const notice = AsyncResult.isSuccess(result) ? result.value.notice : null;
  const canOperate = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const setNotice = useOrchestrationCommand(roomEnvironment.setNotice, { reportFailure: true });
  const [draft, setDraft] = useRoomNoticeDraft(environmentId, roomId);
  // A draft left on the board or another thread waits for the pencil, so it never takes the focus.
  const [editing, setEditing] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const showsEditor = editing && draft !== null && canOperate;
  const editLabel = notice?.text === "" ? gt`Add notice` : gt`Edit notice`;

  const save = async (text: string, expectedRevision: number) => {
    const saved = await setNotice({ environmentId, input: { roomId, text, expectedRevision } });
    if (saved._tag === "Success") {
      setError(null);
      return true;
    }
    if (!isAtomCommandInterrupted(saved)) {
      setError(
        thrownErrorMessage(squashAtomCommandFailure(saved), m) ??
          gt`The notice was not saved. Try again.`,
      );
    }
    return false;
  };

  return (
    <ThreadDetailsSection
      headingId="thread-details-notice-heading"
      title={gt`Notice board`}
      showHeading={false}
      data-thread-details-notice
    >
      <div>
        <div className="relative flex items-center">
          <ThreadDetailsControl
            size="sm"
            variant="ghost"
            part="row"
            render={
              <Link
                to="/room/$environmentId/$taskGroupId"
                params={{ environmentId, taskGroupId: roomId }}
              />
            }
          >
            <MegaphoneIcon aria-hidden className={THREAD_DETAILS_PANEL_ICON_CLASS} />
            <span className={cn("min-w-0 truncate", THREAD_DETAILS_PANEL_LABEL_CLASS)}>
              <T>Notice board</T>
            </span>
            {roomShell?.unread === true ? (
              <span className="size-1.5 shrink-0 rounded-full bg-success">
                <span className="sr-only">{gt`New messages`}</span>
              </span>
            ) : null}
          </ThreadDetailsControl>
          {canOperate && notice !== null && !showsEditor ? (
            <div className="absolute end-1 top-1/2 flex -translate-y-1/2">
              <SharedTooltipTrigger
                render={
                  <ThreadDetailsControl
                    size="icon-xs"
                    variant="ghost"
                    part="icon"
                    aria-label={editLabel}
                    onClick={() => {
                      setDraft(draft ?? { text: notice.text, revision: notice.revision });
                      setEditing(true);
                    }}
                  />
                }
                label={editLabel}
                side="left"
              >
                <PencilIcon aria-hidden className="size-3.5 text-muted-foreground" />
              </SharedTooltipTrigger>
            </div>
          ) : null}
        </div>
        {showsEditor && notice !== null ? (
          <div className="flex flex-col gap-2 px-2.5 pt-1">
            <RoomNoticeEditor
              notice={notice}
              draft={draft}
              onDraftChange={(next) => {
                setDraft(next);
                if (next === null) {
                  setEditing(false);
                  setError(null);
                }
              }}
              onSave={save}
            />
            {error === null ? null : (
              <p role="alert" className="text-xs text-destructive">
                {error}
              </p>
            )}
          </div>
        ) : notice !== null && notice.text !== "" ? (
          <div className="ps-9 pe-2.5 pb-0.5">
            <button
              type="button"
              aria-expanded={expanded}
              className={cn(
                "w-full cursor-pointer rounded-sm text-start text-xs leading-5 whitespace-pre-wrap wrap-anywhere text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                expanded
                  ? "max-h-80 overflow-y-auto"
                  : props.compact
                    ? "line-clamp-2"
                    : "line-clamp-4",
              )}
              onClick={() => setExpanded((current) => !current)}
            >
              {notice.text}
            </button>
          </div>
        ) : null}
      </div>
    </ThreadDetailsSection>
  );
}
