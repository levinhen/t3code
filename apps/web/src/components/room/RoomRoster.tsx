import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import type { RoomMemberStatus } from "@t3tools/client-runtime/state/room-timeline";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import {
  type EnvironmentId,
  ROOM_HANDLE_PATTERN,
  ROOM_RESERVED_HANDLES,
  type RoomMember,
  type TaskGroupId,
  type ThreadId,
} from "@t3tools/contracts";
import { Link } from "@tanstack/react-router";
import { T, useGT, useMessages } from "gt-react";
import { EllipsisIcon, UserPlusIcon } from "lucide-react";
import { useState } from "react";

import { useNewThreadHandler } from "~/hooks/useHandleNewThread";
import { cn } from "~/lib/utils";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Menu, MenuItem, MenuPopup, MenuSeparator, MenuTrigger } from "../ui/menu";
import { AddRoomMemberDialog } from "./AddRoomMemberDialog";
import { roomMemberStatusLabel, type RoomSpeaker } from "./room.logic";
import { RoomAvatar } from "./RoomSpeaker";

export interface RoomRosterMember {
  readonly member: RoomMember;
  readonly shell: EnvironmentThreadShell | null;
  readonly speaker: RoomSpeaker;
  readonly status: RoomMemberStatus;
}

const STATUS_TONE: Record<RoomMemberStatus, string> = {
  idle: "bg-muted-foreground/40",
  working: "bg-info",
  "working-private": "bg-muted-foreground",
  queued: "bg-info/60",
  "needs-approval": "bg-warning",
  asking: "bg-warning",
  failed: "bg-error",
  "waiting-for-writer": "bg-warning/60",
};

/** The room's members, where they work, and what each is doing now. */
export function RoomRoster(props: {
  readonly environmentId: EnvironmentId;
  readonly roomId: TaskGroupId;
  readonly members: ReadonlyArray<RoomRosterMember>;
  readonly canOperate: boolean;
  readonly onRename: (threadId: ThreadId, handle: string) => void;
  readonly onMute: (threadId: ThreadId, muted: boolean) => void;
  readonly onRemove: (threadId: ThreadId) => void;
  readonly onAdd: (threadId: ThreadId) => void;
  readonly onStop: (threadId: ThreadId) => void;
  readonly onMention: (handle: string) => void;
  readonly onShowBeside: (threadId: ThreadId) => void;
}) {
  const gt = useGT();
  const [adding, setAdding] = useState(false);
  const newThread = useNewThreadHandler();
  const projectOf = props.members.find((entry) => entry.shell !== null)?.shell?.projectId ?? null;
  return (
    <aside
      className="hidden w-72 shrink-0 flex-col border-s bg-background lg:flex"
      aria-label={gt("Room members")}
    >
      <div className="flex h-(--workspace-header-height,3rem) items-center border-b px-3 text-sm font-medium">
        <T>Members</T>
        <span className="ms-1.5 text-xs tabular-nums text-muted-foreground">
          {props.members.length}
        </span>
      </div>
      <ul className="flex min-h-0 flex-1 flex-col gap-1 overflow-y-auto p-2">
        {props.members.map((entry) => (
          <RosterRow
            key={entry.member.threadId}
            environmentId={props.environmentId}
            entry={entry}
            canOperate={props.canOperate}
            onRename={props.onRename}
            onMute={props.onMute}
            onRemove={props.onRemove}
            onStop={props.onStop}
            onMention={props.onMention}
            onShowBeside={props.onShowBeside}
          />
        ))}
        <li className="px-2 py-1 text-xs text-muted-foreground">
          <span className="font-medium text-foreground">
            <T>You</T>
          </span>{" "}
          <T>can ask anyone; members see only what is posted to the room.</T>
        </li>
      </ul>
      {props.canOperate ? (
        <div className="flex flex-col gap-1 border-t p-2">
          <Button size="sm" variant="outline" onClick={() => setAdding(true)}>
            <UserPlusIcon aria-hidden />
            <T>Add a thread</T>
          </Button>
          {projectOf === null ? null : (
            <Button
              size="sm"
              variant="ghost"
              onClick={() =>
                void newThread(scopeProjectRef(props.environmentId, projectOf), {
                  taskGroupId: props.roomId,
                })
              }
            >
              <T>Start a new member thread</T>
            </Button>
          )}
        </div>
      ) : null}
      <AddRoomMemberDialog
        open={adding}
        onOpenChange={setAdding}
        environmentId={props.environmentId}
        roomId={props.roomId}
        onAdd={(threadId) => {
          setAdding(false);
          props.onAdd(threadId);
        }}
      />
    </aside>
  );
}

function RosterRow(props: {
  readonly environmentId: EnvironmentId;
  readonly entry: RoomRosterMember;
  readonly canOperate: boolean;
  readonly onRename: (threadId: ThreadId, handle: string) => void;
  readonly onMute: (threadId: ThreadId, muted: boolean) => void;
  readonly onRemove: (threadId: ThreadId) => void;
  readonly onStop: (threadId: ThreadId) => void;
  readonly onMention: (handle: string) => void;
  readonly onShowBeside: (threadId: ThreadId) => void;
}) {
  const { member, shell, speaker, status } = props.entry;
  const gt = useGT();
  const m = useMessages();
  const [renaming, setRenaming] = useState(false);
  const [handle, setHandle] = useState(member.handle);
  const validHandle = ROOM_HANDLE_PATTERN.test(handle) && !ROOM_RESERVED_HANDLES.has(handle);
  const workspace =
    shell === null
      ? null
      : shell.worktreePath === null
        ? gt("project checkout")
        : gt("worktree {branch}", {
            branch: shell.branch ?? shell.worktreePath.split("/").at(-1) ?? shell.worktreePath,
          });
  return (
    <li className="group/roster flex gap-2 rounded-md px-2 py-1.5 hover:bg-accent/40">
      <span className="relative h-fit shrink-0">
        <RoomAvatar speaker={speaker} />
        <span
          aria-hidden
          className={cn(
            "absolute -end-0.5 -bottom-0.5 size-2.5 rounded-full border-2 border-background",
            STATUS_TONE[status],
          )}
        />
      </span>
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <div className="flex min-w-0 items-center gap-1.5">
          {renaming ? (
            <form
              className="flex min-w-0 flex-1 items-center gap-1"
              onSubmit={(event) => {
                event.preventDefault();
                if (!validHandle) return;
                setRenaming(false);
                if (handle !== member.handle) props.onRename(member.threadId, handle);
              }}
            >
              <Input
                size="sm"
                autoFocus
                value={handle}
                aria-label={gt("Handle")}
                aria-invalid={!validHandle}
                onChange={(event) => setHandle(event.target.value.toLowerCase())}
                onBlur={() => setRenaming(false)}
              />
            </form>
          ) : (
            <span className="min-w-0 truncate text-sm font-medium">{speaker.name}</span>
          )}
          {member.mutedAt === null ? null : (
            <Badge variant="secondary">
              <T context="a room member that broadcasts do not wake">Muted</T>
            </Badge>
          )}
          {props.canOperate ? (
            <Menu>
              <MenuTrigger
                render={
                  <Button
                    size="icon-xs"
                    variant="ghost-muted"
                    className="ms-auto"
                    aria-label={gt("Actions for @{handle}", { handle: member.handle })}
                  />
                }
              >
                <EllipsisIcon aria-hidden />
              </MenuTrigger>
              <MenuPopup side="bottom" align="end">
                <MenuItem onClick={() => props.onMention(member.handle)}>
                  <T context="add a room member to the message being written">Mention</T>
                </MenuItem>
                {status === "working" ? (
                  <MenuItem onClick={() => props.onStop(member.threadId)}>
                    <T>Stop its room work</T>
                  </MenuItem>
                ) : null}
                <MenuItem
                  onClick={() => {
                    setHandle(member.handle);
                    setRenaming(true);
                  }}
                >
                  <T>Rename handle</T>
                </MenuItem>
                <MenuItem onClick={() => props.onMute(member.threadId, member.mutedAt === null)}>
                  {member.mutedAt === null ? <T>Mute in broadcasts</T> : <T>Unmute</T>}
                </MenuItem>
                <MenuSeparator />
                <MenuItem variant="destructive" onClick={() => props.onRemove(member.threadId)}>
                  <T>Remove from room</T>
                </MenuItem>
              </MenuPopup>
            </Menu>
          ) : null}
        </div>
        <div className="flex min-w-0 flex-col text-xs text-muted-foreground">
          {speaker.title === null ? null : (
            <span className="truncate text-foreground">{speaker.title}</span>
          )}
          <span className="truncate">
            {`@${member.handle}`}
            {workspace === null ? null : ` · ${workspace}`}
            {shell === null
              ? null
              : ` · ${shell.interactionMode === "plan" ? gt("read-only") : gt("writer")}`}
          </span>
          <span className="flex items-center gap-2">
            {roomMemberStatusLabel(status, m)}
            <button
              type="button"
              className="ms-auto opacity-0 hover:text-foreground group-hover/roster:opacity-100 focus-visible:opacity-100"
              onClick={() => props.onShowBeside(member.threadId)}
            >
              <T>Show beside</T>
            </button>
            <Link
              to="/$environmentId/$threadId"
              params={{ environmentId: props.environmentId, threadId: member.threadId }}
              className="opacity-0 hover:text-foreground group-hover/roster:opacity-100 focus-visible:opacity-100"
            >
              <T>Open thread</T>
            </Link>
          </span>
        </div>
      </div>
    </li>
  );
}
