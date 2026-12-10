import { StackActions } from "@react-navigation/native";

/** A task group's room: room ids are task group ids. */
export type RoomParams = {
  readonly environmentId: string;
  readonly taskGroupId: string;
};

export function roomParams(environmentId: string, taskGroupId: string): RoomParams {
  return { environmentId: String(environmentId), taskGroupId: String(taskGroupId) };
}

/** Opens a task group's room over the current page, so Back returns to it. */
export function openRoom(
  navigation: { readonly dispatch: (action: ReturnType<typeof StackActions.push>) => void },
  environmentId: string,
  taskGroupId: string,
): void {
  navigation.dispatch(StackActions.push("Room", roomParams(environmentId, taskGroupId)));
}
