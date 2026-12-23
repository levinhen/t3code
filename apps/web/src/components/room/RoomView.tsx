import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  type AtomCommandResult,
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  buildRoomTimeline,
  roomMemberStatus,
  type RoomMemberRuns,
} from "@t3tools/client-runtime/state/room-timeline";
import { roomSpeakerLabel } from "@t3tools/client-runtime/state/room-presentation";
import {
  hasStoppableRoomWork,
  mergeRoomHistory,
  type RoomViewState,
} from "@t3tools/client-runtime/state/rooms";
import {
  AuthOrchestrationOperateScope,
  type ChatAttachment,
  type EnvironmentId,
  type ModelSelection,
  type RoomControlAction,
  type RoomHistoryResult,
  RoomMessageId,
  type TaskGroupId,
  type ThreadId,
  roomRunOwner,
} from "@t3tools/contracts";
import { resolveSavedDefaultModelOptions } from "@t3tools/shared/projectSettings";
import { T, useGT, useMessages } from "gt-react";
import { useAtomValue } from "@effect/atom-react";
import { FolderIcon, MegaphoneIcon, PauseIcon, PlayIcon, UsersIcon, XIcon } from "lucide-react";
import { AsyncResult } from "effect/reactivity";
import { lazy, Suspense, useEffect, useRef, useState } from "react";

import { isElectron } from "~/env";
import { useEnvironmentSettings } from "~/hooks/useSettings";
import { randomUUID } from "~/lib/utils";
import { getAppModelOptionsForInstance } from "~/modelSelection";
import { deriveProviderInstanceEntries, providerInstanceEntriesFor } from "~/providerInstances";
import { matchComposerModelItems } from "../chat/composerModelMentions";
import { useEnvironmentProviders } from "../../state/environments";
import { serverEnvironment } from "../../state/server";
import { useEnvironmentScope } from "../../state/session";
import { useVisibleThreadShells } from "../../state/entities";
import { useAtomCommand } from "../../state/use-atom-command";
import { useOrchestrationCommand } from "../../state/use-orchestration-command";
import {
  refreshRoom,
  roomEnvironment,
  useRoom,
  useRoomEnvironmentIds,
  useRoomMemberThreads,
  useRoomNoticeDraft,
} from "../../state/rooms";
import { useTaskGroups } from "../../state/taskGroups";
import { threadEnvironment } from "../../state/threads";
import { Alert, AlertAction, AlertDescription, AlertTitle } from "../ui/alert";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { SidebarInset } from "../ui/sidebar";
import { Spinner } from "../ui/spinner";
import { WorkspacePageHeader } from "../WorkspacePageHeader";
import { RoomBudget } from "./RoomBudget";
import { RoomComposer, type RoomComposerHandle, type RoomComposerReply } from "./RoomComposer";
import {
  type RoomComposerInvite,
  type RoomModelCandidate,
  type RoomSpeaker,
  roomInviteTitle,
  roomSpeakerModelName,
  taskGroupFolderPath,
} from "./room.logic";
import { RoomMemberPane } from "./RoomMemberPane";
import { RoomMemberRequests } from "./RoomMemberRequests";
import { RoomNoticeBar } from "./RoomNoticeBar";
import { RoomRoster, type RoomRosterMember } from "./RoomRoster";

import { RoomTimeline } from "./RoomTimeline";

const TaskGroupFolderPane = lazy(() =>
  import("./TaskGroupFolderPane").then((module) => ({ default: module.TaskGroupFolderPane })),
);

/** A room: its messages and its members' runs on one timeline, the roster beside it. */
export function RoomView(props: {
  readonly environmentId: EnvironmentId;
  readonly roomId: TaskGroupId;
  /** Whether the group's shared folder shows beside the room; the URL keeps it. */
  readonly filesOpen: boolean;
  readonly onFilesOpenChange: (open: boolean) => void;
}) {
  const { environmentId, roomId } = props;
  const gt = useGT();
  const result = useRoom(environmentId, roomId);
  const group = useTaskGroups().find(
    (candidate) => candidate.environmentId === environmentId && candidate.id === roomId,
  );
  const config = useAtomValue(serverEnvironment.configValueAtom(environmentId));
  // Completing a group deletes its folder.
  const folder =
    group === undefined || group.archivedAt !== null ? null : taskGroupFolderPath(config, roomId);
  const showFiles = folder !== null && props.filesOpen;
  const canOperate = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const roomsEnabled = useRoomEnvironmentIds().includes(environmentId);
  const openRoom = useOrchestrationCommand(roomEnvironment.open, { reportFailure: true });
  const title = group?.title ?? gt`Notice board`;

  const room = AsyncResult.isSuccess(result) ? result.value : null;
  return (
    <SidebarInset className="h-dvh min-h-0 overflow-hidden overscroll-y-none">
      {room === null ? (
        <div className="flex min-h-0 min-w-0 flex-1">
          <div className="flex min-h-0 min-w-0 flex-1 flex-col bg-background">
            <WorkspacePageHeader electron={isElectron} reserveNativeControls className="border-b">
              <h1 className="min-w-0 flex-1 truncate text-sm font-medium">{title}</h1>
              {folder === null ? null : (
                <SharedFolderToggle
                  pressed={showFiles}
                  onClick={() => props.onFilesOpenChange(!showFiles)}
                />
              )}
            </WorkspacePageHeader>
            <div className="flex flex-1 items-center justify-center p-6">
              {AsyncResult.isFailure(result) ? (
                <Alert variant="info" className="max-w-md">
                  <AlertTitle>
                    <T>The notice board is off for this task group</T>
                  </AlertTitle>
                  <AlertDescription>
                    {roomsEnabled ? (
                      <T>
                        Turn it on to give its threads one notice they all read, and a place to talk
                        to each other and to you.
                      </T>
                    ) : (
                      <T>Turn on Notice board in Settings → Threads on this server first.</T>
                    )}
                  </AlertDescription>
                  {roomsEnabled && canOperate ? (
                    <AlertAction>
                      <Button
                        size="sm"
                        onClick={() =>
                          void openRoom({ environmentId, input: { roomId } }).then((opened) => {
                            if (opened._tag === "Success") refreshRoom(environmentId, roomId);
                          })
                        }
                      >
                        <T>Turn on notice board</T>
                      </Button>
                    </AlertAction>
                  ) : null}
                </Alert>
              ) : (
                <Spinner />
              )}
            </div>
          </div>
          {showFiles ? (
            <Suspense fallback={null}>
              <TaskGroupFolderPane
                key={folder}
                environmentId={environmentId}
                folder={folder}
                onClose={() => props.onFilesOpenChange(false)}
              />
            </Suspense>
          ) : null}
        </div>
      ) : (
        <LoadedRoomView
          environmentId={environmentId}
          roomId={roomId}
          title={title}
          room={room}
          canOperate={canOperate}
          folder={folder}
          filesOpen={showFiles}
          onFilesOpenChange={props.onFilesOpenChange}
        />
      )}
    </SidebarInset>
  );
}

function SharedFolderToggle(props: { readonly pressed: boolean; readonly onClick: () => void }) {
  const gt = useGT();
  return (
    <Button
      size="icon-xs"
      variant="ghost"
      aria-pressed={props.pressed}
      aria-label={gt`Shared folder`}
      onClick={props.onClick}
    >
      <FolderIcon aria-hidden />
    </Button>
  );
}

function LoadedRoomView(props: {
  readonly environmentId: EnvironmentId;
  readonly roomId: TaskGroupId;
  readonly title: string;
  readonly room: RoomViewState;
  readonly canOperate: boolean;
  readonly folder: string | null;
  readonly filesOpen: boolean;
  readonly onFilesOpenChange: (open: boolean) => void;
}) {
  const { environmentId, roomId, canOperate, folder } = props;
  const gt = useGT();
  const m = useMessages();
  const [older, setOlder] = useState<ReadonlyArray<RoomHistoryResult>>([]);
  const [loadingEarlier, setLoadingEarlier] = useState(false);
  const [reply, setReply] = useState<RoomComposerReply | null>(null);
  const [rosterOpen, setRosterOpen] = useState(true);
  // A member's thread shown beside the room, in the roster's place.
  const [besideThreadId, setBesideThreadId] = useState<ThreadId | null>(null);
  const [noticeDraft, setNoticeDraft] = useRoomNoticeDraft(environmentId, roomId);
  const [error, setError] = useState<string | null>(null);
  const composerRef = useRef<RoomComposerHandle | null>(null);
  const room = older.reduce(mergeRoomHistory, props.room);
  const { state } = room;
  const shells = useVisibleThreadShells();
  const memberThreads = useRoomMemberThreads(
    environmentId,
    room.members.map((member) => member.threadId),
  );
  const post = useOrchestrationCommand(roomEnvironment.post, { reportFailure: true });
  const control = useOrchestrationCommand(roomEnvironment.control, { reportFailure: true });
  const updateMember = useOrchestrationCommand(roomEnvironment.updateMember, {
    reportFailure: true,
  });
  const openRoom = useOrchestrationCommand(roomEnvironment.open, { reportFailure: true });
  const closeRoom = useOrchestrationCommand(roomEnvironment.close, { reportFailure: true });
  const setTaskGroup = useOrchestrationCommand(threadEnvironment.setTaskGroup, {
    reportFailure: true,
  });
  const interruptTurn = useOrchestrationCommand(threadEnvironment.interruptTurn, {
    reportFailure: true,
  });
  const setNotice = useOrchestrationCommand(roomEnvironment.setNotice, { reportFailure: true });
  const markRead = useAtomCommand(roomEnvironment.markRead);
  const loadHistory = useAtomCommand(roomEnvironment.history);
  const loadMessage = useAtomCommand(roomEnvironment.getMessage);

  const serverProviders = useEnvironmentProviders().get(environmentId) ?? [];
  const providers = deriveProviderInstanceEntries(serverProviders);
  const settings = useEnvironmentSettings(environmentId);
  const shellOf = (threadId: ThreadId) =>
    shells.find((shell) => shell.environmentId === environmentId && shell.id === threadId) ?? null;
  const speakerOf = (
    threadId: ThreadId,
    handle: string,
    selection: ModelSelection | null,
  ): RoomSpeaker => {
    const shell = shellOf(threadId);
    const current = selection ?? shell?.modelSelection ?? null;
    const provider = providers.find((entry) => entry.instanceId === current?.instanceId);
    const joinIndex = room.members.findIndex((member) => member.threadId === threadId);
    return {
      threadId,
      handle,
      name:
        room.members[joinIndex]?.displayName ??
        (current === null ? `@${handle}` : roomSpeakerModelName(current, provider)),
      title: shell?.title ?? null,
      provider,
      tone: joinIndex === -1 ? null : joinIndex,
    };
  };
  const projectionOf = (threadId: ThreadId) =>
    memberThreads.find((entry) => entry.threadId === threadId)?.projection ?? null;
  const deliveries = room.deliveries.map((delivery) => ({ ...delivery, roomId }));
  const memberRuns: ReadonlyArray<RoomMemberRuns> = room.members.flatMap((member) => {
    const projection = projectionOf(member.threadId);
    return projection === null
      ? []
      : [
          {
            threadId: member.threadId,
            handle: member.handle,
            runs: projection.runs,
            joinedAt: member.joinedAt,
          },
        ];
  });
  const timeline = buildRoomTimeline({ room, memberRuns });
  const activeRunOf = (shell: ReturnType<typeof shellOf>) => shell?.runtime?.activeRunId ?? null;
  const speakers = room.members.map((member) => speakerOf(member.threadId, member.handle, null));
  // Invited members work in the first member's project, so only its providers can be offered.
  const inviteProjectId =
    room.members.map((member) => shellOf(member.threadId)).find((shell) => shell !== null)
      ?.projectId ?? null;
  const findModels = (query: string): ReadonlyArray<RoomModelCandidate> => {
    if (inviteProjectId === null) return [];
    const entries = providerInstanceEntriesFor(serverProviders, settings, inviteProjectId);
    const modelOptionsByInstance = new Map(
      entries.map((entry) => [entry.instanceId, getAppModelOptionsForInstance(settings, entry)]),
    );
    return matchComposerModelItems({ instanceEntries: entries, modelOptionsByInstance, query }).map(
      (item) => {
        const options =
          resolveSavedDefaultModelOptions(
            settings,
            { projectId: inviteProjectId },
            { instanceId: item.instanceId, model: item.model },
          ) ?? [];
        const selection: ModelSelection = {
          instanceId: item.instanceId,
          model: item.model,
          ...(options.length === 0 ? {} : { options }),
        };
        const provider = entries.find((entry) => entry.instanceId === item.instanceId);
        return {
          key: item.id,
          selection,
          name: roomSpeakerModelName(selection, provider),
          provider,
        };
      },
    );
  };
  /** Why a woken member has not started yet, for the request it waits on. */
  const waitingLabelOf = (threadId: ThreadId) =>
    activeRunOf(shellOf(threadId)) === null ? null : gt`waits for its current turn to end`;
  const roster: ReadonlyArray<RoomRosterMember> = room.members.map((member, index) => {
    const shell = shellOf(member.threadId);
    const projection = projectionOf(member.threadId);
    const activeRunId = activeRunOf(shell);
    return {
      member,
      shell,
      speaker: speakers[index]!,
      status: roomMemberStatus({
        status: shell === null ? null : (shell.runtime?.status ?? "idle"),
        activeRunId,
        pendingApproval: shell?.hasPendingApprovals === true,
        pendingQuestion: shell?.hasPendingUserInput === true,
        activeRunForRoom:
          activeRunId !== null &&
          projection !== null &&
          roomRunOwner(projection.runs, deliveries, activeRunId)?.roomId === roomId,
      }),
    };
  });

  const unreadThrough = state.lastSeq > state.readSeq ? state.lastSeq : null;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- tells the server the user saw the room, which clears its unread dot on every device
  useEffect(() => {
    if (unreadThrough === null || !canOperate) return;
    void markRead({ environmentId, input: { roomId, throughSeq: unreadThrough } });
  }, [unreadThrough, canOperate, environmentId, roomId, markRead]);

  const reportFailure = (result: AtomCommandResult<unknown, unknown>, fallback: string) => {
    if (result._tag !== "Failure") {
      setError(null);
      return;
    }
    if (isAtomCommandInterrupted(result)) return;
    setError(thrownErrorMessage(squashAtomCommandFailure(result), m) ?? fallback);
  };
  const runControl = async (action: RoomControlAction) => {
    const result = await control({
      environmentId,
      input: { roomId, operationId: randomUUID(), expectedVersion: state.version, action },
    });
    reportFailure(result, gt`The notice board could not be changed. Try again.`);
    return result._tag === "Success";
  };
  const saveNotice = async (text: string, expectedRevision: number) => {
    const result = await setNotice({ environmentId, input: { roomId, text, expectedRevision } });
    reportFailure(result, gt`The notice was not saved. Try again.`);
    return result._tag === "Success";
  };
  const send = async (input: {
    readonly text: string;
    readonly replyTo: number | null;
    readonly attachments: ReadonlyArray<ChatAttachment>;
    readonly invites: ReadonlyArray<RoomComposerInvite>;
  }) => {
    const result = await post({
      environmentId,
      input: {
        roomId,
        messageId: RoomMessageId.make(randomUUID()),
        text: input.text,
        ...(input.replyTo === null ? {} : { replyTo: input.replyTo }),
        ...(input.attachments.length === 0 ? {} : { attachments: input.attachments }),
        ...(input.invites.length === 0
          ? {}
          : {
              invites: input.invites.map((invite) => ({
                threadId: invite.speaker.threadId,
                modelSelection: invite.selection,
                handle: invite.speaker.handle,
                title: roomInviteTitle(input.text, props.title),
              })),
            }),
      },
    });
    reportFailure(result, gt`The message was not sent. Try again.`);
    if (result._tag === "Success") setReply(null);
    return result._tag === "Success";
  };
  const loadEarlier = async () => {
    const first = room.messages[0]?.seq;
    if (first === undefined || loadingEarlier) return;
    setLoadingEarlier(true);
    const result = await loadHistory({ environmentId, input: { roomId, beforeSeq: first } });
    setLoadingEarlier(false);
    if (result._tag === "Success") setOlder((current) => [...current, result.value]);
  };
  const readWhole = async (seq: number) => {
    const result = await loadMessage({ environmentId, input: { roomId, seq } });
    if (result._tag !== "Success") return;
    setOlder((current) => [
      ...current,
      { messages: [result.value], wakes: [], deliveries: [], hasEarlier: room.hasEarlier },
    ]);
  };
  const wake = (threadId: ThreadId, seq: number, type: "wake-blocked" | "wake-again") =>
    void updateMember({
      environmentId,
      input: { roomId, threadId, action: { type, seq } },
    }).then((result) => reportFailure(result, gt`The member could not be woken. Try again.`));

  const besideMember = room.members.find((member) => member.threadId === besideThreadId);
  const filesBeside = folder !== null && props.filesOpen && besideMember === undefined;
  const open = state.status === "open";
  return (
    <div className="flex min-h-0 min-w-0 flex-1">
      <div className="flex min-h-0 min-w-0 flex-1 flex-col bg-background">
        <WorkspacePageHeader electron={isElectron} reserveNativeControls className="border-b">
          <div className="flex min-w-0 flex-1 items-center gap-2 overflow-hidden">
            <h1 className="min-w-0 truncate text-sm font-medium">{props.title}</h1>
            {open ? null : (
              <Badge variant="secondary">
                <T>Closed</T>
              </Badge>
            )}
            {open && state.pausedAt !== null ? (
              <Badge variant="warning">
                {state.pauseReason === "budget" ? gt`Paused at budget` : gt`Paused`}
              </Badge>
            ) : null}
            {open ? (
              <RoomBudget
                state={state}
                canOperate={canOperate}
                onSetBudget={(budgetPerBatch) => runControl({ type: "set-budget", budgetPerBatch })}
              />
            ) : null}
          </div>
          {canOperate && open ? (
            <div className="flex shrink-0 items-center gap-1">
              {room.notice.text.length === 0 && noticeDraft === null ? (
                <Button
                  size="xs"
                  variant="ghost"
                  onClick={() => setNoticeDraft({ text: "", revision: room.notice.revision })}
                >
                  <MegaphoneIcon aria-hidden />
                  <T>Add notice</T>
                </Button>
              ) : null}
              {state.pausedAt === null ? (
                <Button
                  size="xs"
                  variant="ghost"
                  onClick={() => void runControl({ type: "pause" })}
                >
                  <PauseIcon aria-hidden />
                  <T>Pause</T>
                </Button>
              ) : (
                <Button
                  size="xs"
                  variant="ghost"
                  onClick={() => void runControl({ type: "resume" })}
                >
                  <PlayIcon aria-hidden />
                  <T>Continue</T>
                </Button>
              )}
              <Button
                size="xs"
                variant="ghost"
                onClick={() =>
                  void closeRoom({ environmentId, input: { roomId } }).then((result) =>
                    reportFailure(result, gt`The notice board could not be closed. Try again.`),
                  )
                }
              >
                <XIcon aria-hidden />
                <T>Close notice board</T>
              </Button>
            </div>
          ) : null}
          {canOperate && !open ? (
            <Button
              size="xs"
              variant="outline"
              onClick={() => void openRoom({ environmentId, input: { roomId } })}
            >
              <T>Reopen notice board</T>
            </Button>
          ) : null}
          {folder === null ? null : (
            <SharedFolderToggle
              pressed={filesBeside}
              onClick={() => {
                if (filesBeside) {
                  props.onFilesOpenChange(false);
                  return;
                }
                setBesideThreadId(null);
                props.onFilesOpenChange(true);
              }}
            />
          )}
          <Button
            size="icon-xs"
            variant="ghost"
            aria-pressed={rosterOpen && besideMember === undefined && !filesBeside}
            aria-label={gt`Members`}
            onClick={() => {
              // With a member's thread or the shared folder beside the room, this brings the roster back.
              if (besideMember !== undefined || filesBeside) {
                setBesideThreadId(null);
                if (filesBeside) props.onFilesOpenChange(false);
                setRosterOpen(true);
                return;
              }
              setRosterOpen((current) => !current);
            }}
          >
            <UsersIcon aria-hidden />
          </Button>
        </WorkspacePageHeader>
        <RoomNoticeBar
          notice={room.notice}
          canOperate={canOperate && open}
          draft={open ? noticeDraft : null}
          onDraftChange={setNoticeDraft}
          onSave={saveNotice}
        />
        {error === null ? null : (
          <div className="border-b px-4 py-2">
            <Alert variant="error">
              <AlertDescription>{error}</AlertDescription>
            </Alert>
          </div>
        )}
        <RoomTimeline
          environmentId={environmentId}
          room={room}
          entries={timeline}
          projectionOf={projectionOf}
          speakerOf={speakerOf}
          speakers={speakers}
          waitingLabelOf={waitingLabelOf}
          onMention={
            canOperate && open ? (handle) => composerRef.current?.mention(handle) : undefined
          }
          onRestoreNotice={
            canOperate && open ? (text) => void saveNotice(text, room.notice.revision) : undefined
          }
          canOperate={canOperate && open}
          hasEarlier={room.hasEarlier}
          loadingEarlier={loadingEarlier}
          onLoadEarlier={() => void loadEarlier()}
          onReadWhole={(seq) => void readWhole(seq)}
          onReply={(message) =>
            setReply({
              seq: message.seq,
              author:
                message.author.type === "agent"
                  ? roomSpeakerLabel(
                      speakerOf(message.author.threadId, message.author.handle, null),
                    )
                  : message.author.type === "user"
                    ? gt`you`
                    : gt`system`,
              mention: message.author.type === "agent" ? message.author.handle : null,
            })
          }
          onWake={wake}
          onShowBeside={setBesideThreadId}
        />
        <RoomMemberRequests
          environmentId={environmentId}
          canOperate={canOperate}
          members={room.members.map((member) => {
            const shell = shellOf(member.threadId);
            return {
              threadId: member.threadId,
              name: speakerOf(member.threadId, member.handle, null).name,
              pendingApproval: shell?.hasPendingApprovals === true,
              pendingQuestion: shell?.hasPendingUserInput === true,
            };
          })}
        />
        <RoomComposer
          ref={composerRef}
          environmentId={environmentId}
          speakers={speakers}
          findModels={findModels}
          state={state}
          disabled={!canOperate || !open}
          reply={reply}
          onCancelReply={() => setReply(null)}
          onContinue={() => void runControl({ type: "resume" })}
          onStop={
            canOperate && hasStoppableRoomWork(props.room)
              ? () => runControl({ type: "stop" })
              : undefined
          }
          onSend={send}
        />
      </div>
      {besideMember !== undefined ? (
        <RoomMemberPane
          key={besideMember.threadId}
          environmentId={environmentId}
          speaker={speakerOf(besideMember.threadId, besideMember.handle, null)}
          projection={projectionOf(besideMember.threadId)}
          onClose={() => setBesideThreadId(null)}
        />
      ) : filesBeside ? (
        <Suspense fallback={null}>
          <TaskGroupFolderPane
            key={folder}
            environmentId={environmentId}
            folder={folder}
            onClose={() => props.onFilesOpenChange(false)}
          />
        </Suspense>
      ) : rosterOpen ? (
        <RoomRoster
          environmentId={environmentId}
          roomId={roomId}
          members={roster}
          canOperate={canOperate && open}
          onRename={(threadId, displayName) =>
            void updateMember({
              environmentId,
              input: { roomId, threadId, action: { type: "rename", displayName } },
            }).then((result) => reportFailure(result, gt`That name could not be used.`))
          }
          onMute={(threadId, muted) =>
            void updateMember({
              environmentId,
              input: { roomId, threadId, action: { type: muted ? "mute" : "unmute" } },
            })
          }
          onRemove={(threadId) =>
            void setTaskGroup({ environmentId, input: { threadId, taskGroupId: null } })
          }
          onAdd={(threadId) =>
            void setTaskGroup({ environmentId, input: { threadId, taskGroupId: roomId } })
          }
          onStop={(threadId) => void interruptTurn({ environmentId, input: { threadId } })}
          onMention={(handle) => composerRef.current?.mention(handle)}
          onShowBeside={setBesideThreadId}
        />
      ) : null}
    </div>
  );
}
