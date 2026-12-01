import type { RoomState } from "@t3tools/contracts";
import { T, useGT, Var } from "gt-react";
import { useState } from "react";

import { Button } from "../ui/button";
import {
  NumberField,
  NumberFieldDecrement,
  NumberFieldGroup,
  NumberFieldIncrement,
  NumberFieldInput,
} from "../ui/number-field";
import { Popover, PopoverPopup, PopoverTitle, PopoverTrigger } from "../ui/popover";

const MAX_BUDGET = 100;

/**
 * The header's wake count, which opens the room's budget: how many times members may wake each
 * other after each of the user's messages before the room pauses.
 */
export function RoomBudget(props: {
  readonly state: RoomState;
  readonly canOperate: boolean;
  readonly onSetBudget: (budgetPerBatch: number) => Promise<boolean>;
}) {
  const { state } = props;
  const gt = useGT();
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState<number | null>(state.budgetPerBatch);
  const [saving, setSaving] = useState(false);
  const batch = state.batch;
  const changed = draft !== null && draft !== state.budgetPerBatch;
  const save = async () => {
    if (draft === null || !changed || saving) return;
    setSaving(true);
    const saved = await props.onSetBudget(draft);
    setSaving(false);
    if (saved) setOpen(false);
  };
  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (next) setDraft(state.budgetPerBatch);
      }}
    >
      <PopoverTrigger render={<Button size="xs" variant="ghost-muted" data-testid="room-budget" />}>
        <span className="tabular-nums">
          {batch === null
            ? gt("{granted} wakes", { granted: state.budgetPerBatch })
            : gt("{used}/{granted} wakes", { used: batch.used, granted: batch.granted })}
        </span>
      </PopoverTrigger>
      <PopoverPopup align="start" className="w-80">
        <div className="flex flex-col gap-3 text-sm">
          <PopoverTitle>
            <T>Wake budget</T>
          </PopoverTitle>
          <p className="text-muted-foreground">
            {batch === null ? (
              <T>
                After each of your messages, members may wake each other this many times. Past that
                the room pauses until you continue it.
              </T>
            ) : (
              <T>
                Members woke each other <Var>{batch.used}</Var> of <Var>{batch.granted}</Var> times
                since your last message. Past that the room pauses until you continue it.
              </T>
            )}
          </p>
          <div className="flex items-end gap-2">
            <NumberField
              size="sm"
              className="w-32"
              min={1}
              max={MAX_BUDGET}
              step={1}
              value={draft}
              disabled={!props.canOperate}
              onValueChange={setDraft}
            >
              <NumberFieldGroup>
                <NumberFieldDecrement aria-label={gt("Decrease")} />
                <NumberFieldInput
                  aria-label={gt("Wakes per message")}
                  onKeyDown={(event) => {
                    if (event.key === "Enter") void save();
                  }}
                />
                <NumberFieldIncrement aria-label={gt("Increase")} />
              </NumberFieldGroup>
            </NumberField>
            <Button
              size="sm"
              disabled={!props.canOperate || !changed || saving}
              onClick={() => void save()}
            >
              <T>Save</T>
            </Button>
          </div>
          <p className="text-xs text-muted-foreground">
            <T>A new budget applies from your next message, and to each Continue.</T>
          </p>
        </div>
      </PopoverPopup>
    </Popover>
  );
}
