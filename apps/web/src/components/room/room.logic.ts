import { roomEffortSuffix } from "@t3tools/client-runtime/state/room-presentation";
import { deriveThreadTitleSeed } from "@t3tools/client-runtime/operations";
import {
  freeRoomHandle,
  type ModelSelection,
  roomHandleFor,
  type ServerConfig,
  type TaskGroupId,
  taskGroupFolderName,
  type ThreadId,
} from "@t3tools/contracts";
import { resolveWorkspaceFilePath } from "@t3tools/shared/path";

import type { ProviderInstanceEntry } from "~/providerInstances";
import { getTriggerDisplayModelName } from "../chat/providerIconUtils";

/** The task group's shared folder on its server's host, or null when that server does not say. */
export function taskGroupFolderPath(
  config: ServerConfig | null | undefined,
  taskGroupId: TaskGroupId,
): string | null {
  const root = config?.taskGroupFoldersRoot;
  const name = taskGroupFolderName(taskGroupId);
  return root === undefined || name === null ? null : resolveWorkspaceFilePath(name, root);
}

/** Who speaks in the room: a member by its model, effort and thread, not by its handle. */
export interface RoomSpeaker {
  readonly threadId: ThreadId;
  readonly handle: string;
  /** Model and effort, such as "Opus 5.5 xh"; the handle when the model is unknown. */
  readonly name: string;
  readonly title: string | null;
  readonly provider: ProviderInstanceEntry | undefined;
  /**
   * Its place in the room's join order, which picks its name color: members of one model share a
   * name, so the color tells them apart. Null for one no longer in the room.
   */
  readonly tone: number | null;
}

/** A model the user can bring into the room by mentioning it. */
export interface RoomModelCandidate {
  readonly key: string;
  /** With the options the user last picked for this model. */
  readonly selection: ModelSelection;
  /** Model and effort, as the room names members. */
  readonly name: string;
  readonly provider: ProviderInstanceEntry | undefined;
}

/** A model mentioned in the composer, which joins as a new member when the message goes out. */
export interface RoomComposerInvite {
  readonly speaker: RoomSpeaker;
  readonly selection: ModelSelection;
}

/**
 * The member a picked model becomes, under the first handle no member or other invite holds. It
 * joins after them, so its color comes next.
 */
export function roomInviteFor(
  candidate: RoomModelCandidate,
  takenHandles: ReadonlyArray<string>,
  threadId: ThreadId,
): RoomComposerInvite {
  const handle = freeRoomHandle(
    roomHandleFor({
      model: candidate.selection.model,
      providerInstanceId: candidate.selection.instanceId,
    }),
    new Set(takenHandles),
  );
  return {
    selection: candidate.selection,
    speaker: {
      threadId,
      handle,
      name: candidate.name,
      title: null,
      provider: candidate.provider,
      tone: takenHandles.length,
    },
  };
}

/** An invited member's thread title: the message that invites it, without its mentions. */
export function roomInviteTitle(text: string, roomTitle: string): string {
  return deriveThreadTitleSeed({
    text: text.replace(/(^|\s)@[a-z0-9-]+(?![a-z0-9-])/gu, "$1"),
    attachments: [],
    fallbackLabels: [roomTitle],
  });
}

/** A member's model and reasoning effort as the room names it, such as "Opus 5.5 xh". */
export function roomSpeakerModelName(
  selection: ModelSelection,
  provider: Pick<ProviderInstanceEntry, "driverKind" | "models"> | undefined,
): string {
  const model = provider?.models.find((candidate) => candidate.slug === selection.model);
  const name =
    model === undefined ? selection.model : getTriggerDisplayModelName(model, provider?.driverKind);
  const effort = roomEffortSuffix(selection, model?.capabilities?.optionDescriptors ?? []);
  return effort === null ? name : `${name} ${effort}`;
}
