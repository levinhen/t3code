import { useAtomValue } from "@effect/atom-react";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  type AtomCommandResult,
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { RoomWake } from "@t3tools/contracts/room";
import { AsyncResult } from "effect/reactivity";
import { T, useGT, useMessages, Var } from "gt-react";
import { EllipsisIcon, FolderOpenIcon, MegaphoneIcon, PencilIcon, PlusIcon } from "lucide-react";
import { type ReactNode, useEffect, useState } from "react";

import { cn, randomUUID } from "~/lib/utils";
import { useRemoteOpenResolution } from "~/remoteOpen";
import { useRightPanelStore } from "~/rightPanelStore";
import { useQuietThreadShell } from "~/state/entities";
import {
  refreshRoom,
  roomEnvironment,
  type RoomViewState,
  useRoom,
  useRoomEnvironmentIds,
  useRoomNoticeDraft,
} from "~/state/rooms";
import { serverEnvironment } from "~/state/server";
import { useEnvironmentScope } from "~/state/session";
import { shellEnvironment } from "~/state/shell";
import type { EnvironmentTaskGroupShell } from "~/state/taskGroups";
import { useAtomCommand } from "~/state/use-atom-command";
import { useOrchestrationCommand } from "~/state/use-orchestration-command";
import { textDirection } from "~/textDirection";
import ChatMarkdown from "../ChatMarkdown";
import FileBrowserPanel from "../files/FileBrowserPanel";
import { RelativeTime } from "../RelativeTime";
import { Alert, AlertAction, AlertDescription, AlertTitle } from "../ui/alert";
import { Button } from "../ui/button";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../ui/menu";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { Spinner } from "../ui/spinner";
import { toastManager } from "../ui/toast";
import { RoomNoticeEditor } from "./RoomNoticeEditor";
import { taskGroupFolderPath } from "./room.logic";
import { useThreadTaskGroup } from "./useThreadTaskGroup";

/** The right panel's notice board: the task group's notice above the files in its shared folder. */
export default function NoticeBoardPanel(props: {
  readonly threadRef: ScopedThreadRef;
  readonly visible: boolean;
  readonly workspaceMutationId: string | null;
}) {
  const { threadRef } = props;
  const { environmentId } = threadRef;
  const group = useThreadTaskGroup(threadRef);
  const config = useAtomValue(serverEnvironment.configValueAtom(environmentId));
  if (group === undefined) return null;
  if (group === null) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-2 p-6 text-center">
        <MegaphoneIcon aria-hidden className="size-6 text-muted-foreground/60" />
        <p className="text-sm font-medium">
          <T>This thread is in no task group</T>
        </p>
        <p className="max-w-60 text-xs text-muted-foreground">
          <T>Threads in one task group share a notice board and a folder.</T>
        </p>
      </div>
    );
  }
  const folder = taskGroupFolderPath(config, group.id);
  return (
    <div
      key={`${environmentId}:${group.id}`}
      className="flex min-h-0 flex-1 flex-col"
      data-testid="notice-board-panel"
    >
      <NoticeSection
        group={group}
        folder={folder}
        threadRef={threadRef}
        visible={props.visible}
        workspaceMutationId={props.workspaceMutationId}
      />
      {folder === null ? null : (
        <SharedFolderSection
          threadRef={threadRef}
          folder={folder}
          workspaceMutationId={props.workspaceMutationId}
        />
      )}
    </div>
  );
}

function SectionHeader(props: {
  readonly id: string;
  readonly title: string;
  readonly detail?: ReactNode;
  readonly children?: ReactNode;
}) {
  return (
    <div className="flex h-9 shrink-0 items-center gap-2 ps-3 pe-2">
      <h2 id={props.id} className="shrink-0 text-xs font-medium text-muted-foreground">
        {props.title}
      </h2>
      <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground/70">
        {props.detail}
      </span>
      {props.children}
    </div>
  );
}

function NoticeSection(props: {
  readonly group: EnvironmentTaskGroupShell;
  readonly folder: string | null;
  readonly threadRef: ScopedThreadRef;
  readonly visible: boolean;
  readonly workspaceMutationId: string | null;
}) {
  const { group, folder } = props;
  const { environmentId, id: roomId } = group;
  const gt = useGT();
  const m = useMessages();
  const result = useRoom(environmentId, group.room == null ? null : roomId);
  const room = AsyncResult.isSuccess(result) ? result.value : null;
  const canOperate = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const [draft, setDraft] = useRoomNoticeDraft(environmentId, roomId);
  const [startedEditing, setStartedEditing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const setNotice = useOrchestrationCommand(roomEnvironment.setNotice, { reportFailure: true });
  const closeRoom = useOrchestrationCommand(roomEnvironment.close, { reportFailure: true });
  const markRead = useAtomCommand(roomEnvironment.markRead);

  const unreadThrough =
    room !== null && room.state.lastSeq > room.state.readSeq ? room.state.lastSeq : null;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- tells the server the user saw the board, which clears its unread dot on every device
  useEffect(() => {
    if (unreadThrough === null || !canOperate || !props.visible) return;
    void markRead({ environmentId, input: { roomId, throughSeq: unreadThrough } });
  }, [unreadThrough, canOperate, props.visible, environmentId, roomId, markRead]);

  /** Whether the command went through; otherwise the section says why not. */
  const settle = (outcome: AtomCommandResult<unknown, unknown>, fallback: string) => {
    if (outcome._tag === "Success") {
      setError(null);
      return true;
    }
    if (!isAtomCommandInterrupted(outcome)) {
      setError(thrownErrorMessage(squashAtomCommandFailure(outcome), m) ?? fallback);
    }
    return false;
  };

  const open = room?.state.status === "open";
  const notice = room?.notice ?? null;
  const editable = canOperate && open;
  const edit = () => {
    if (notice === null) return;
    setStartedEditing(true);
    setDraft({ text: notice.text, revision: notice.revision });
  };
  const editing = editable && draft !== null;
  return (
    <section
      aria-labelledby="notice-board-notice"
      className={cn(
        "flex shrink-0 flex-col",
        folder === null ? "min-h-0 flex-1" : "max-h-3/5 border-b",
      )}
    >
      <SectionHeader
        id="notice-board-notice"
        title={gt({ context: "the task group's notice, a heading" })`Notice`}
        detail={
          open && !editing && notice !== null && notice.text !== "" && notice.updatedAt !== null ? (
            <RelativeTime timestamp={notice.updatedAt} />
          ) : null
        }
      >
        {editable && !editing && notice !== null && notice.text !== "" ? (
          <SharedTooltipTrigger
            render={
              <Button
                size="icon-xs"
                variant="ghost-muted"
                aria-label={gt`Edit notice`}
                onClick={edit}
              />
            }
            label={gt`Edit notice`}
          >
            <PencilIcon aria-hidden />
          </SharedTooltipTrigger>
        ) : null}
        {editable ? (
          <Menu>
            <MenuTrigger
              render={
                <Button
                  size="icon-xs"
                  variant="ghost-muted"
                  aria-label={gt`Notice board options`}
                />
              }
            >
              <EllipsisIcon aria-hidden />
            </MenuTrigger>
            <MenuPopup align="end">
              <MenuItem
                onClick={() =>
                  void closeRoom({ environmentId, input: { roomId } }).then((outcome) =>
                    settle(outcome, gt`The notice board could not be closed. Try again.`),
                  )
                }
              >
                <T>Close notice board</T>
              </MenuItem>
            </MenuPopup>
          </Menu>
        ) : null}
      </SectionHeader>
      <div
        tabIndex={-1}
        data-workspace-focus-default
        className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-3 pt-0.5 pb-3 outline-none"
      >
        {error === null ? null : (
          <p role="alert" className="text-xs text-destructive">
            {error}
          </p>
        )}
        {group.room == null ? (
          <BoardOff group={group} closed={false} canOperate={canOperate} settle={settle} />
        ) : room === null || notice === null ? (
          AsyncResult.isFailure(result) ? (
            <NoticeHint
              text={<T>The notice did not load.</T>}
              action={
                <Button
                  size="xs"
                  variant="outline"
                  onClick={() => refreshRoom(environmentId, roomId)}
                >
                  <T>Retry</T>
                </Button>
              }
            />
          ) : (
            <Spinner size="sm" />
          )
        ) : (
          <>
            {open ? (
              <HeldMessages
                environmentId={environmentId}
                room={room}
                canOperate={canOperate}
                settle={settle}
              />
            ) : (
              <BoardOff group={group} closed canOperate={canOperate} settle={settle} />
            )}
            {editing ? (
              <RoomNoticeEditor
                notice={notice}
                draft={draft}
                autoFocus={startedEditing}
                onDraftChange={(next) => {
                  setDraft(next);
                  if (next === null) {
                    setStartedEditing(false);
                    setError(null);
                  }
                }}
                onSave={async (text, expectedRevision) =>
                  settle(
                    await setNotice({ environmentId, input: { roomId, text, expectedRevision } }),
                    gt`The notice was not saved. Try again.`,
                  )
                }
              />
            ) : notice.text !== "" ? (
              <ChatMarkdown
                text={notice.text}
                cwd={folder ?? undefined}
                threadRef={props.threadRef}
                environmentId={environmentId}
                workspaceMutationId={props.workspaceMutationId}
                className={cn("text-sm", !open && "text-muted-foreground")}
                lineBreaks
              />
            ) : open ? (
              <NoticeHint
                text={
                  <T>
                    No notice yet. Every thread in the task group reads it on its next turn, and
                    agents keep it current.
                  </T>
                }
                action={
                  canOperate ? (
                    <Button size="xs" variant="outline" onClick={edit}>
                      <PlusIcon aria-hidden />
                      <T>Add notice</T>
                    </Button>
                  ) : null
                }
              />
            ) : null}
          </>
        )}
      </div>
    </section>
  );
}

function NoticeHint(props: { readonly text: ReactNode; readonly action: ReactNode }) {
  return (
    <div className="flex flex-col items-start gap-2">
      <p className="text-xs text-muted-foreground">{props.text}</p>
      {props.action}
    </div>
  );
}

interface BoardActionProps {
  readonly group: EnvironmentTaskGroupShell;
  readonly canOperate: boolean;
  readonly settle: (outcome: AtomCommandResult<unknown, unknown>, fallback: string) => boolean;
}

/** A board never turned on, or closed since. */
function BoardOff(props: BoardActionProps & { readonly closed: boolean }) {
  const { closed } = props;
  const { environmentId, id: roomId } = props.group;
  const gt = useGT();
  const enabled = useRoomEnvironmentIds().includes(environmentId);
  const openRoom = useOrchestrationCommand(roomEnvironment.open, { reportFailure: true });
  return (
    <NoticeHint
      text={
        !enabled ? (
          <T>To use a notice here, turn on Notice board in Settings → Threads for this server.</T>
        ) : closed ? (
          <T>The notice board is closed, so threads no longer get the notice.</T>
        ) : (
          <T>Turn on the notice board to give this task group one notice every thread reads.</T>
        )
      }
      action={
        enabled && props.canOperate ? (
          <Button
            size="xs"
            variant="outline"
            onClick={() =>
              void openRoom({ environmentId, input: { roomId } }).then((outcome) =>
                props.settle(outcome, gt`The notice board could not be turned on. Try again.`),
              )
            }
          >
            {closed ? <T>Reopen notice board</T> : <T>Turn on notice board</T>}
          </Button>
        ) : null
      }
    />
  );
}

/** What waits for the user: messages between threads that only the user can let through. */
function HeldMessages(props: {
  readonly environmentId: EnvironmentId;
  readonly room: RoomViewState;
  readonly canOperate: boolean;
  readonly settle: BoardActionProps["settle"];
}) {
  const { environmentId, room, canOperate, settle } = props;
  const { state } = room;
  const gt = useGT();
  const control = useOrchestrationCommand(roomEnvironment.control, { reportFailure: true });
  const generations = new Map(room.members.map((member) => [member.threadId, member.generation]));
  const blocked = room.wakes.filter(
    (wake) => wake.status === "blocked" && generations.get(wake.threadId) === wake.generation,
  );
  return (
    <>
      {state.pausedAt === null ? null : (
        <Alert variant="warning" size="compact">
          <AlertTitle>
            {state.pauseReason === "budget" ? (
              <T>These threads have messaged each other many times, so the rest are on hold</T>
            ) : (
              <T>Messages between these threads are on hold</T>
            )}
          </AlertTitle>
          {canOperate ? (
            <AlertAction>
              <Button
                size="xs"
                variant="outline"
                onClick={() =>
                  void control({
                    environmentId,
                    input: {
                      roomId: state.roomId,
                      operationId: randomUUID(),
                      expectedVersion: state.version,
                      action: { type: "resume" },
                    },
                  }).then((outcome) =>
                    settle(outcome, gt`The messages could not be let through. Try again.`),
                  )
                }
              >
                <T>Continue</T>
              </Button>
            </AlertAction>
          ) : null}
        </Alert>
      )}
      {blocked.map((wake) => (
        <BlockedMessage
          key={`${wake.seq}:${wake.threadId}`}
          environmentId={environmentId}
          room={room}
          wake={wake}
          canOperate={canOperate}
          settle={settle}
        />
      ))}
    </>
  );
}

function BlockedMessage(props: {
  readonly environmentId: EnvironmentId;
  readonly room: RoomViewState;
  readonly wake: RoomWake;
  readonly canOperate: boolean;
  readonly settle: BoardActionProps["settle"];
}) {
  const { environmentId, room, wake } = props;
  const gt = useGT();
  const updateMember = useOrchestrationCommand(roomEnvironment.updateMember, {
    reportFailure: true,
  });
  const target = useQuietThreadShell(scopeThreadRef(environmentId, wake.threadId));
  const title =
    target?.title ??
    `@${room.members.find((member) => member.threadId === wake.threadId)?.handle ?? ""}`;
  const message = room.messages.find((candidate) => candidate.seq === wake.seq);
  return (
    <Alert variant="warning" size="compact">
      <AlertTitle>
        <T>
          A message to{" "}
          <Var>
            <bdi dir={textDirection(title)}>{title}</bdi>
          </Var>{" "}
          waits for you
        </T>
      </AlertTitle>
      <AlertDescription>
        {message === undefined ? null : (
          <p dir="auto" className="line-clamp-3 wrap-anywhere">
            {message.text}
          </p>
        )}
      </AlertDescription>
      {props.canOperate ? (
        <AlertAction>
          <Button
            size="xs"
            variant="outline"
            onClick={() =>
              void updateMember({
                environmentId,
                input: {
                  roomId: room.state.roomId,
                  threadId: wake.threadId,
                  action: { type: "wake-blocked", seq: wake.seq },
                },
              }).then((outcome) =>
                props.settle(outcome, gt`The message could not be let through. Try again.`),
              )
            }
          >
            <T context="button: lets a held message reach a thread">Deliver</T>
          </Button>
        </AlertAction>
      ) : null}
    </Alert>
  );
}

function SharedFolderSection(props: {
  readonly threadRef: ScopedThreadRef;
  readonly folder: string;
  readonly workspaceMutationId: string | null;
}) {
  const { threadRef, folder } = props;
  const { environmentId } = threadRef;
  const gt = useGT();
  const config = useAtomValue(serverEnvironment.configValueAtom(environmentId));
  const remoteOpen = useRemoteOpenResolution(environmentId);
  const openInEditor = useAtomCommand(shellEnvironment.openInEditor, { reportFailure: false });
  // The file manager opens on the server's host, so only offer it when that is this machine.
  const canReveal =
    remoteOpen.isResolved &&
    remoteOpen.state.mode === "local-exec" &&
    config?.availableEditors.includes("file-manager") === true;
  return (
    <section aria-labelledby="notice-board-folder" className="flex min-h-0 flex-1 flex-col">
      <SectionHeader id="notice-board-folder" title={gt`Shared folder`}>
        {canReveal ? (
          <SharedTooltipTrigger
            render={
              <Button
                size="icon-xs"
                variant="ghost-muted"
                aria-label={gt`Open in file manager`}
                onClick={() =>
                  void openInEditor({
                    environmentId,
                    input: { cwd: folder, editor: "file-manager" },
                  }).then((outcome) => {
                    if (outcome._tag !== "Failure") return;
                    toastManager.add({
                      type: "error",
                      title: gt`Could not open the shared folder`,
                      description: folder,
                    });
                  })
                }
              />
            }
            label={gt`Open in file manager`}
          >
            <FolderOpenIcon aria-hidden />
          </SharedTooltipTrigger>
        ) : null}
      </SectionHeader>
      <FileBrowserPanel
        environmentId={environmentId}
        cwd={folder}
        projectName={gt`Shared folder`}
        hostFolder
        selectedPath={null}
        selectedPathRevealId={0}
        onOpenFile={(path, tabMode) =>
          useRightPanelStore.getState().openFile(threadRef, path, undefined, tabMode)
        }
        workspaceMutationId={props.workspaceMutationId}
      />
    </section>
  );
}
