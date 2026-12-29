import type { EnvironmentId, TaskGroupId } from "@t3tools/contracts/baseSchemas";
import { useNavigation } from "@react-navigation/native";
import { useGT } from "gt-react-native";

import type { AppBarAction } from "../../components/ui/AppBar.types";
import { useRoomTaskGroup } from "../../state/rooms";
import { openRoom } from "./room-navigation";

/** The thread header's way into its task group's room, while that group has room chat. */
export function useOpenRoomAction(
  environmentId: EnvironmentId,
  taskGroupId: TaskGroupId | null | undefined,
): AppBarAction | null {
  const gt = useGT();
  const navigation = useNavigation();
  const group = useRoomTaskGroup(environmentId, taskGroupId);
  if (group === null || group.room == null) return null;
  return {
    accessibilityLabel: gt`Open notice board`,
    icon: "megaphone",
    subtitle: group.title,
    overflowOnly: true,
    onPress: () => openRoom(navigation, environmentId, group.id),
  };
}
