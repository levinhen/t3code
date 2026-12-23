import {
  isListedThreadLineage,
  type EnvironmentId,
  type TaskGroupId,
  type ThreadId,
} from "@t3tools/contracts";
import { T, useGT } from "gt-react";
import { useState } from "react";

import { useVisibleThreadShells } from "../../state/entities";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogDescription,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Input } from "../ui/input";

/** Moves an existing thread into the room's task group, which makes it a member. */
export function AddRoomMemberDialog(props: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly environmentId: EnvironmentId;
  readonly roomId: TaskGroupId;
  readonly onAdd: (threadId: ThreadId) => void;
}) {
  const gt = useGT();
  const [query, setQuery] = useState("");
  const shells = useVisibleThreadShells(props.open);
  const needle = query.trim().toLowerCase();
  const candidates = shells
    .filter(
      (shell) =>
        shell.environmentId === props.environmentId &&
        shell.taskGroupId !== props.roomId &&
        shell.archivedAt === null &&
        shell.deletedAt === null &&
        isListedThreadLineage(shell.lineage) &&
        shell.delegatedFrom == null &&
        (needle.length === 0 || shell.title.toLowerCase().includes(needle)),
    )
    .slice(0, 50);
  return (
    <Dialog
      open={props.open}
      onOpenChange={(open) => {
        // Each opening starts a fresh search.
        if (!open) setQuery("");
        props.onOpenChange(open);
      }}
    >
      <DialogPopup className="max-w-lg">
        <DialogHeader>
          <DialogTitle>
            <T>Add a thread to the task group</T>
          </DialogTitle>
          <DialogDescription>
            <T>
              The thread joins with its own model, workspace and history. Members never see its
              private turns, and joining revokes any guest link it has.
            </T>
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <Input
            autoFocus
            value={query}
            aria-label={gt`Search threads`}
            placeholder={gt`Search threads`}
            onChange={(event) => setQuery(event.target.value)}
          />
          <ul className="mt-2 flex max-h-80 flex-col gap-0.5 overflow-y-auto">
            {candidates.length === 0 ? (
              <li className="px-2 py-4 text-center text-sm text-muted-foreground">
                <T>No threads to add.</T>
              </li>
            ) : null}
            {candidates.map((shell) => (
              <li key={shell.id}>
                <Button
                  variant="ghost"
                  size="sm"
                  className="w-full justify-start"
                  onClick={() => {
                    setQuery("");
                    props.onAdd(shell.id);
                  }}
                >
                  <span className="min-w-0 truncate">{shell.title}</span>
                  <span className="ms-auto shrink-0 text-xs text-muted-foreground">
                    {shell.modelSelection.model}
                  </span>
                </Button>
              </li>
            ))}
          </ul>
        </DialogPanel>
      </DialogPopup>
    </Dialog>
  );
}
