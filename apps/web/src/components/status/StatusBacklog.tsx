import {
  parseScopedProjectKey,
  scopedProjectKey,
  scopeProjectRef,
} from "@t3tools/client-runtime/environment";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/models";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
  type AtomCommandResult,
} from "@t3tools/client-runtime/state/runtime";
import {
  AuthOrchestrationOperateScope,
  BACKLOG_ITEM_MAX_CHARS,
  type BacklogAddInput,
  type BacklogItem,
  type EnvironmentId,
} from "@t3tools/contracts";
import { T, useGT, useMessages } from "gt-react";
import { PlayIcon, PlusIcon, Trash2Icon, XIcon } from "lucide-react";
import { useState } from "react";

import { useNewThreadHandler } from "../../hooks/useHandleNewThread";
import { useStableCallback } from "../../hooks/useStableCallback";
import { backlogEnvironment, type EnvironmentBacklogItem } from "../../state/backlog";
import { recordBehavior } from "../../state/behaviorLog";
import { useEnvironmentScopeDenied } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import { formatRelativeTimeLabel } from "../../timestampFormat";
import { Button } from "../ui/button";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Textarea } from "../ui/textarea";
import { stackedThreadToast, toastManager } from "../ui/toast";
import { CardAction, CardToolbar, FoldHeader, RowList } from "./statusCardParts";

/** Saving to, starting from and removing from the To start list, with failure and undo toasts. */
export function useBacklogActions() {
  const gt = useGT();
  const m = useMessages();
  const newThread = useNewThreadHandler();
  const addItem = useAtomCommand(backlogEnvironment.add, { reportFailure: false });
  const removeItem = useAtomCommand(backlogEnvironment.remove, { reportFailure: false });
  const fail = (title: string, result: AtomCommandResult<unknown, unknown>) => {
    if (result._tag !== "Failure" || isAtomCommandInterrupted(result)) return;
    toastManager.add(
      stackedThreadToast({
        type: "error",
        title,
        description:
          thrownErrorMessage(squashAtomCommandFailure(result), m) ?? gt`An error occurred.`,
      }),
    );
  };
  const add = useStableCallback(async (environmentId: EnvironmentId, input: BacklogAddInput) => {
    const result = await addItem({ environmentId, input });
    if (result._tag === "Failure") fail(gt`Could not save to To start`, result);
    return result._tag === "Success";
  });
  const remove = useStableCallback(async (entry: EnvironmentBacklogItem, doneTitle: string) => {
    const result = await removeItem({
      environmentId: entry.environmentId,
      input: { id: entry.item.id },
    });
    if (result._tag === "Failure") {
      fail(gt`Could not remove from To start`, result);
      return;
    }
    const removed = result.value.item;
    if (removed === null) return;
    const toastId = toastManager.add(
      stackedThreadToast({
        type: "success",
        title: doneTitle,
        description: removed.text,
        actionProps: {
          children: gt`Undo`,
          onClick: () => {
            toastManager.close(toastId);
            void add(entry.environmentId, restoreInput(removed));
          },
        },
      }),
    );
  });
  /** Opens a new thread with the item in its composer, and takes it off the list. */
  const start = useStableCallback(async (entry: EnvironmentBacklogItem) => {
    const { item } = entry;
    const opened = await newThread(scopeProjectRef(entry.environmentId, item.projectId), {
      prompt: item.text,
      ...(item.taskGroupId === null ? {} : { taskGroupId: item.taskGroupId }),
    });
    if (opened === null) return;
    recordBehavior("status_page.card_acted", { data: { action: "start_backlog" } });
    await remove(entry, gt`Moved to a new thread`);
  });
  return { add, remove, start };
}

const restoreInput = (item: BacklogItem): BacklogAddInput => ({
  text: item.text,
  projectId: item.projectId,
  taskGroupId: item.taskGroupId,
  sourceThreadId: item.sourceThreadId,
});

const projectKeyOf = (project: Pick<EnvironmentProject, "environmentId" | "id">) =>
  scopedProjectKey(scopeProjectRef(project.environmentId, project.id));

export function StatusBacklogSection(props: {
  readonly items: ReadonlyArray<EnvironmentBacklogItem>;
  readonly projects: ReadonlyArray<EnvironmentProject>;
  /** The project a new item goes under unless the user picks another. */
  readonly defaultProjectKey: string | null;
  /** Opens the add form, as the command palette's capture does; null leaves it to the user. */
  readonly addRequest: string | null;
  readonly onAddRequestDone: () => void;
  readonly nowMs: number;
}) {
  const gt = useGT();
  const actions = useBacklogActions();
  const [listOpen, setListOpen] = useState(false);
  const [formOpen, setFormOpen] = useState(false);
  const formShown = formOpen || props.addRequest !== null;
  const open = listOpen || formShown;
  const requestedProject =
    props.addRequest === null ? null : parseScopedProjectKey(props.addRequest);
  const projectTitleOf = (environmentId: EnvironmentId, projectId: string) =>
    props.projects.find(
      (project) => project.environmentId === environmentId && project.id === projectId,
    )?.title ?? null;
  const close = () => {
    setFormOpen(false);
    props.onAddRequestDone();
  };
  const title = gt({ context: "status board column: work the user means to start later" })`To start`;
  return (
    <section data-status-column="backlog" aria-label={title}>
      <FoldHeader
        open={open}
        onToggle={() => {
          if (open) close();
          setListOpen(!open);
        }}
        marker={
          <span aria-hidden className="size-2 rounded-full border border-muted-foreground/60" />
        }
        title={title}
        count={props.items.length}
        detail={null}
        action={
          formShown ? null : (
            <CardAction label={gt`Add to To start`} onClick={() => setFormOpen(true)}>
              <PlusIcon />
            </CardAction>
          )
        }
      />
      {open ? (
        <div className="mt-1 mb-2 flex flex-col gap-2">
          {formShown ? (
            <BacklogAddForm
              key={props.addRequest ?? "local"}
              projects={props.projects}
              initialProjectKey={
                requestedProject === null
                  ? props.defaultProjectKey
                  : scopedProjectKey(requestedProject)
              }
              onAdd={actions.add}
              onClose={close}
            />
          ) : null}
          {props.items.length === 0 ? (
            formShown ? null : (
              <p className="rounded-lg border border-dashed px-3 py-4 text-center text-xs text-muted-foreground">
                <T context="empty To start column on the status board">
                  Nothing saved for later. Agents add here when you ask them to.
                </T>
              </p>
            )
          ) : (
            <RowList>
              {props.items.map((entry) => (
                <BacklogItemRow
                  key={`${entry.environmentId}:${entry.item.id}`}
                  entry={entry}
                  projectTitle={projectTitleOf(entry.environmentId, entry.item.projectId)}
                  nowMs={props.nowMs}
                  onStart={actions.start}
                  onRemove={(removed) => actions.remove(removed, gt`Removed from To start`)}
                />
              ))}
            </RowList>
          )}
        </div>
      ) : null}
    </section>
  );
}

function BacklogAddForm(props: {
  readonly projects: ReadonlyArray<EnvironmentProject>;
  readonly initialProjectKey: string | null;
  readonly onAdd: (environmentId: EnvironmentId, input: BacklogAddInput) => Promise<boolean>;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const choices = props.projects.filter((project) => !project.archivedAt);
  const [text, setText] = useState("");
  const [project, setProject] = useState(
    () =>
      choices.find((each) => projectKeyOf(each) === props.initialProjectKey) ?? choices[0] ?? null,
  );
  const [saving, setSaving] = useState(false);
  const denied = useEnvironmentScopeDenied(
    project?.environmentId ?? null,
    AuthOrchestrationOperateScope,
  );
  const trimmed = text.trim();
  const canAdd = trimmed.length > 0 && project !== null && !denied && !saving;
  const submit = async () => {
    if (!canAdd || project === null) return;
    setSaving(true);
    const added = await props.onAdd(project.environmentId, {
      text: trimmed,
      projectId: project.id,
    });
    setSaving(false);
    if (added) setText("");
  };
  return (
    <form
      data-backlog-add-form
      className="flex flex-col gap-2 rounded-lg border bg-card p-2 shadow-xs/5"
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      <Textarea
        size="sm"
        rows={2}
        autoFocus
        maxLength={BACKLOG_ITEM_MAX_CHARS}
        value={text}
        aria-label={gt`What to start later`}
        placeholder={gt`What to start later, as you'd ask an agent`}
        onChange={(event) => setText(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Escape") {
            event.preventDefault();
            props.onClose();
          } else if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
            event.preventDefault();
            void submit();
          }
        }}
      />
      <div className="flex min-w-0 items-center gap-1.5">
        <Select
          value={project === null ? null : projectKeyOf(project)}
          onValueChange={(value) =>
            setProject(choices.find((each) => projectKeyOf(each) === value) ?? null)
          }
        >
          <SelectTrigger size="sm" className="min-w-0 flex-1" aria-label={gt`Project`}>
            <SelectValue>{project?.title ?? gt`Pick a project`}</SelectValue>
          </SelectTrigger>
          <SelectPopup>
            {choices.map((each) => (
              <SelectItem key={projectKeyOf(each)} value={projectKeyOf(each)}>
                {each.title}
              </SelectItem>
            ))}
          </SelectPopup>
        </Select>
        <Button type="submit" size="sm" disabled={!canAdd}>
          {gt`Add`}
        </Button>
        <Button
          type="button"
          size="icon-sm"
          variant="ghost-muted"
          aria-label={gt`Close`}
          onClick={props.onClose}
        >
          <XIcon />
        </Button>
      </div>
    </form>
  );
}

function BacklogItemRow(props: {
  readonly entry: EnvironmentBacklogItem;
  readonly projectTitle: string | null;
  readonly nowMs: number;
  readonly onStart: (entry: EnvironmentBacklogItem) => void;
  readonly onRemove: (entry: EnvironmentBacklogItem) => void;
}) {
  const gt = useGT();
  const messages = useMessages();
  const { entry } = props;
  const denied = useEnvironmentScopeDenied(entry.environmentId, AuthOrchestrationOperateScope);
  const canStart = !denied && props.projectTitle !== null;
  return (
    <div
      data-backlog-item
      className="group/card relative transition-colors hover:bg-accent/40"
    >
      <button
        type="button"
        aria-label={gt`Start in a new thread: ${{ prompt: entry.item.text }}`}
        disabled={!canStart}
        onClick={() => props.onStart(entry)}
        className="absolute inset-0 cursor-pointer outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring disabled:cursor-default"
      />
      <div className="pointer-events-none relative flex min-w-0 flex-col gap-1 px-3 py-2.5">
        <p className="line-clamp-3 text-sm whitespace-pre-wrap wrap-anywhere">{entry.item.text}</p>
        <div className="flex min-w-0 items-center gap-2 text-xs text-muted-foreground">
          <span className="min-w-0 flex-1 truncate">
            {props.projectTitle ?? gt`Project not found`}
          </span>
          <span className="shrink-0 tabular-nums">
            {formatRelativeTimeLabel(entry.item.createdAt, props.nowMs, messages)}
          </span>
        </div>
      </div>
      {denied ? null : (
        <CardToolbar>
          {canStart ? (
            <CardAction label={gt`Start in a new thread`} onClick={() => props.onStart(entry)}>
              <PlayIcon />
            </CardAction>
          ) : null}
          <CardAction label={gt`Remove from To start`} onClick={() => props.onRemove(entry)}>
            <Trash2Icon />
          </CardAction>
        </CardToolbar>
      )}
    </div>
  );
}
