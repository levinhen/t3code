import { EnvironmentId, TaskGroupId } from "@t3tools/contracts";
import { useNavigate, useParams } from "@tanstack/react-router";
import { useGT } from "gt-react";
import { MegaphoneIcon, PauseIcon, PlayIcon, SquareIcon } from "lucide-react";
import { AsyncResult } from "effect/reactivity";

import { randomUUID } from "~/lib/utils";
import { useOrchestrationCommand } from "../../state/use-orchestration-command";
import { roomEnvironment, useRoom, useRoomEnvironmentIds } from "../../state/rooms";
import { taskGroupEnvironment, useTaskGroups } from "../../state/taskGroups";
import { type CommandPaletteActionItem, ITEM_ICON_CLASS } from "../CommandPalette.logic";

/**
 * Room commands for the palette: open any room, start a new one, and pause, continue or stop the
 * room on screen.
 */
export function useRoomPaletteItems(input: {
  readonly preferredEnvironmentId: EnvironmentId | null;
}): ReadonlyArray<CommandPaletteActionItem> {
  const gt = useGT();
  const navigate = useNavigate();
  const groups = useTaskGroups();
  const roomEnvironmentIds = useRoomEnvironmentIds();
  const createTaskGroup = useOrchestrationCommand(taskGroupEnvironment.createTaskGroup, {
    reportFailure: true,
  });
  const openRoom = useOrchestrationCommand(roomEnvironment.open, { reportFailure: true });
  const control = useOrchestrationCommand(roomEnvironment.control, { reportFailure: true });
  const routeEnvironmentId = useParams({ strict: false, select: (params) => params.environmentId });
  const routeTaskGroupId = useParams({ strict: false, select: (params) => params.taskGroupId });
  const current =
    routeEnvironmentId === undefined || routeTaskGroupId === undefined
      ? null
      : {
          environmentId: EnvironmentId.make(routeEnvironmentId),
          roomId: TaskGroupId.make(routeTaskGroupId),
        };
  const currentRoom = useRoom(current?.environmentId ?? null, current?.roomId ?? null);
  const showRoom = (environmentId: EnvironmentId, taskGroupId: TaskGroupId) =>
    navigate({ to: "/room/$environmentId/$taskGroupId", params: { environmentId, taskGroupId } });

  const items: Array<CommandPaletteActionItem> = [];
  const newRoomEnvironment =
    input.preferredEnvironmentId !== null &&
    roomEnvironmentIds.includes(input.preferredEnvironmentId)
      ? input.preferredEnvironmentId
      : (roomEnvironmentIds[0] ?? null);
  if (newRoomEnvironment !== null) {
    items.push({
      kind: "action",
      value: "action:room-new",
      searchTerms: ["notice", "room", "group chat", "new room", "agents talk", "team"],
      title: gt`New notice board`,
      icon: <MegaphoneIcon className={ITEM_ICON_CLASS} />,
      run: async () => {
        const taskGroupId = TaskGroupId.make(randomUUID());
        const created = await createTaskGroup({
          environmentId: newRoomEnvironment,
          input: { taskGroupId, title: gt`New task group`, autoSummarizeTitle: false },
        });
        if (created._tag !== "Success") return;
        const opened = await openRoom({
          environmentId: newRoomEnvironment,
          input: { roomId: taskGroupId },
        });
        if (opened._tag === "Success") await showRoom(newRoomEnvironment, taskGroupId);
      },
    });
  }
  for (const group of groups) {
    if (group.room == null || group.archivedAt !== null) continue;
    items.push({
      kind: "action",
      value: `action:room-open:${group.environmentId}:${group.id}`,
      searchTerms: ["notice", "room", "group chat", group.title],
      title: gt`Open notice board: ${{ title: group.title }}`,
      icon: <MegaphoneIcon className={ITEM_ICON_CLASS} />,
      run: async () => {
        await showRoom(group.environmentId, group.id);
      },
    });
  }
  const room = AsyncResult.isSuccess(currentRoom) ? currentRoom.value : null;
  if (current !== null && room !== null && room.state.status === "open") {
    const run = (action: "pause" | "resume" | "stop") => async () => {
      await control({
        environmentId: current.environmentId,
        input: {
          roomId: current.roomId,
          operationId: randomUUID(),
          expectedVersion: room.state.version,
          action: { type: action },
        },
      });
    };
    items.push(
      room.state.pausedAt === null
        ? {
            kind: "action",
            value: "action:room-pause",
            searchTerms: ["room", "pause"],
            title: gt`Pause this discussion`,
            icon: <PauseIcon className={ITEM_ICON_CLASS} />,
            run: run("pause"),
          }
        : {
            kind: "action",
            value: "action:room-resume",
            searchTerms: ["room", "continue", "resume"],
            title: gt`Continue this discussion`,
            icon: <PlayIcon className={ITEM_ICON_CLASS} />,
            run: run("resume"),
          },
      {
        kind: "action",
        value: "action:room-stop",
        searchTerms: ["room", "stop", "interrupt", "work"],
        title: gt`Stop this discussion`,
        icon: <SquareIcon className={ITEM_ICON_CLASS} />,
        run: run("stop"),
      },
    );
  }
  return items;
}
