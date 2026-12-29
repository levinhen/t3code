import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { useGT } from "gt-react-native";
import { View } from "react-native";

import { ComposerInlineControl } from "../../components/ComposerToolbar";
import { Menu } from "../../components/ui/Menu";
import { useOpenTaskGroups } from "../../state/taskGroups";
import {
  resolveNewTaskGroupChoice,
  setNewTaskGroupChoice,
  useNewTaskGroupChoice,
} from "./new-task-group-choice";

const NONE = "none";
const NEW = "new";
const GROUP_PREFIX = "group:";

/** Picks the task group a new thread joins: none, an open one, or a new one made on send. */
export function NewTaskGroupControl(props: {
  readonly draftKey: string | null;
  readonly environmentId: EnvironmentId;
  readonly disabled: boolean;
}) {
  const gt = useGT();
  const groups = useOpenTaskGroups(props.environmentId);
  const choice = resolveNewTaskGroupChoice(
    useNewTaskGroupChoice(props.draftKey),
    props.environmentId,
    groups,
  );
  const draftKey = props.draftKey;
  if (draftKey === null) return null;

  const taskGroupLabel = gt`Task group`;
  const newLabel = gt`New task group`;
  const chosenGroup =
    choice.kind === "existing" ? groups.find((group) => group.id === choice.taskGroupId) : null;
  const label = choice.kind === "new" ? newLabel : (chosenGroup?.title ?? taskGroupLabel);
  const stateOf = (on: boolean) => (on ? ("on" as const) : ("off" as const));

  return (
    <Menu
      title={taskGroupLabel}
      style={{ flexShrink: 1, minWidth: 0 }}
      accessibilityLabel={
        choice.kind === "none" ? gt`Task group: none` : gt`Task group: ${{ label }}`
      }
      accessibilityRole="button"
      actions={[
        {
          id: NONE,
          title: gt`No task group`,
          state: stateOf(choice.kind === "none"),
          attributes: { disabled: props.disabled },
        },
        {
          id: NEW,
          title: newLabel,
          image: "plus",
          state: stateOf(choice.kind === "new"),
          attributes: { disabled: props.disabled },
        },
        ...(groups.length === 0
          ? []
          : [
              {
                id: "groups",
                title: gt`Task groups`,
                displayInline: true,
                subactions: groups.map((group) => ({
                  id: `${GROUP_PREFIX}${group.id}`,
                  title: group.title,
                  state: stateOf(chosenGroup?.id === group.id),
                  attributes: { disabled: props.disabled },
                })),
              },
            ]),
      ]}
      onPressAction={({ nativeEvent }) => {
        if (nativeEvent.event === NONE) setNewTaskGroupChoice(draftKey, { kind: "none" });
        else if (nativeEvent.event === NEW) setNewTaskGroupChoice(draftKey, { kind: "new" });
        else {
          const group = groups.find(
            (candidate) => `${GROUP_PREFIX}${candidate.id}` === nativeEvent.event,
          );
          if (group) setNewTaskGroupChoice(draftKey, { kind: "existing", taskGroupId: group.id });
        }
      }}
    >
      <View pointerEvents="none">
        <ComposerInlineControl
          chevronDirection="down"
          disabled={props.disabled}
          icon="rectangle.stack"
          label={label}
          maxWidth="100%"
          selected={choice.kind !== "none"}
        />
      </View>
    </Menu>
  );
}
