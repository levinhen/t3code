import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { msg, T, useGT, useMessages } from "gt-react";
import { LayersIcon, PlusIcon } from "lucide-react";
import { memo } from "react";

import {
  type DraftId,
  type DraftTaskGroupChoice,
  useComposerDraftStore,
} from "../composerDraftStore";
import { cn } from "../lib/utils";
import { useTaskGroups } from "../state/taskGroups";
import { taskGroupColorClasses } from "../taskGroupColors";
import { useComposerMenuProps } from "./chat/composerEventScope";
import { ComposerSelectControl } from "./chat/ComposerControl";
import { ComposerContextLabel } from "./ComposerContextLabel";
import { compareTaskGroups } from "./sidebar/taskGroups.logic";
import { Select, SelectGroup, SelectGroupLabel, SelectItem, SelectPopup } from "./ui/select";
import { SharedTooltipTrigger } from "./ui/shared-tooltip";

const NONE_VALUE = "none";
const NEW_VALUE = "new";
const EXISTING_VALUE_PREFIX = "group:";

/** Picks the task group a new thread joins: none, an open one, or a new one made on send. */
export const ComposerTaskGroupSelector = memo(function ComposerTaskGroupSelector(props: {
  draftId: DraftId;
  environmentId: EnvironmentId;
}) {
  const gt = useGT();
  const m = useMessages();
  const composerFloatingLayerProps = useComposerMenuProps();
  const taskGroupId = useComposerDraftStore(
    (store) => store.draftThreadsByThreadKey[props.draftId]?.taskGroupId ?? null,
  );
  const newTaskGroup = useComposerDraftStore(
    (store) => store.draftThreadsByThreadKey[props.draftId]?.newTaskGroup === true,
  );
  const setDraftThreadContext = useComposerDraftStore((store) => store.setDraftThreadContext);
  const groups = useTaskGroups()
    .filter((group) => group.environmentId === props.environmentId && group.archivedAt === null)
    .toSorted(compareTaskGroups);
  const taskGroupLabel = m(msg("Task group"));
  const newLabel = m(msg("New task group"));
  const noneLabel = m(msg("No task group"));
  const value = newTaskGroup
    ? NEW_VALUE
    : taskGroupId === null
      ? NONE_VALUE
      : `${EXISTING_VALUE_PREFIX}${taskGroupId}`;
  const items = [
    { value: NONE_VALUE, label: noneLabel },
    { value: NEW_VALUE, label: newLabel },
    ...groups.map((group) => ({
      value: `${EXISTING_VALUE_PREFIX}${group.id}`,
      label: group.title,
    })),
  ];
  const chosenLabel = items.find((item) => item.value === value)?.label ?? taskGroupLabel;
  const choose = (next: string | null) => {
    const setChoice = (taskGroup: DraftTaskGroupChoice) =>
      setDraftThreadContext(props.draftId, { taskGroup });
    if (next === NONE_VALUE) return setChoice({ kind: "none" });
    if (next === NEW_VALUE) return setChoice({ kind: "new" });
    const group = groups.find((candidate) => `${EXISTING_VALUE_PREFIX}${candidate.id}` === next);
    if (group) setChoice({ kind: "existing", taskGroupId: group.id });
  };

  return (
    <Select modal={false} value={value} onValueChange={choose} items={items}>
      <SharedTooltipTrigger
        render={
          <ComposerSelectControl
            size="xs"
            className="min-w-0 shrink"
            aria-label={gt`Task group: ${{ label: chosenLabel }}`}
            data-composer-context-control
          />
        }
        label={taskGroupLabel}
      >
        <LayersIcon className="size-3" />
        <ComposerContextLabel>
          {value === NONE_VALUE ? taskGroupLabel : chosenLabel}
        </ComposerContextLabel>
      </SharedTooltipTrigger>
      <SelectPopup
        alignItemWithTrigger={false}
        {...composerFloatingLayerProps}
        className="w-[min(18rem,calc(100vw-2rem))]"
      >
        <SelectGroup>
          <SelectItem value={NONE_VALUE}>{noneLabel}</SelectItem>
          <SelectItem value={NEW_VALUE}>
            <span className="inline-flex items-center gap-1.5">
              <PlusIcon aria-hidden className="size-3" />
              {newLabel}
            </span>
          </SelectItem>
        </SelectGroup>
        {groups.length > 0 ? (
          <SelectGroup>
            <SelectGroupLabel>
              <T>Task groups</T>
            </SelectGroupLabel>
            {groups.map((group) => (
              <SelectItem key={group.id} value={`${EXISTING_VALUE_PREFIX}${group.id}`}>
                <span className="inline-flex min-w-0 items-center gap-1.5">
                  <span
                    aria-hidden
                    className={cn(
                      "size-2 shrink-0 rounded-full",
                      taskGroupColorClasses(group.color).accent,
                    )}
                  />
                  <span className="truncate">{group.title}</span>
                </span>
              </SelectItem>
            ))}
          </SelectGroup>
        ) : null}
      </SelectPopup>
    </Select>
  );
});
