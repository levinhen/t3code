import { useAtomValue } from "@effect/atom-react";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId, WorkflowDefinitionProblem } from "@t3tools/contracts";
import { scopedWorkflowName } from "@t3tools/shared/workflowScope";
import { useBlocker } from "@tanstack/react-router";
import { T, useGT, Var } from "gt-react";
import { CodeIcon } from "lucide-react";
import { useRef, useState, type KeyboardEvent, type ReactNode } from "react";

import { requestConfirmDialog } from "../../confirmDialog";
import { isMacPlatform } from "../../lib/utils";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Spinner } from "../ui/spinner";
import { type DiskChange, diskChange, staleAfterSave } from "./WorkflowDefinitionEditor.logic";
import { ShowCode, WorkflowSettings } from "./WorkflowDefinitionForm";
import { readDefinitionForm } from "./workflowFields";
import { WorkflowProblemList } from "./WorkflowProblemList";
import { WorkflowChip } from "./WorkflowRunFeed";

const PROBLEMS_IN_PANEL = "rounded-md border px-3";

/**
 * One workflow's standard options as a form, written back into the file that defines it and
 * saved with the same check as the code editor.
 */
export default function WorkflowEditDialog({
  environmentId,
  workflow,
  away,
  onClose,
  onShowCode,
}: {
  readonly environmentId: EnvironmentId;
  /** The workflow's full name, folder included. */
  readonly workflow: string;
  /** The environment's name while it is not connected. */
  readonly away: string | null;
  readonly onClose: () => void;
  /** Leave for the file's code, at `line` when one is given. */
  readonly onShowCode: (file: string, line?: number) => void;
}) {
  const gt = useGT();
  const query = useEnvironmentQuery(
    serverEnvironment.workflowDefinition({ environmentId, input: {} }),
  );
  // The engine only knows names: the file is the one whose workflows include this one.
  const defining =
    query.data?.files.find((file) =>
      file.workflows.some((tag) => tag.replace(/@\d+$/, "") === workflow),
    ) ?? null;
  if (query.data && defining !== null) {
    return (
      <EditForm
        key={defining.name}
        environmentId={environmentId}
        workflow={workflow}
        file={defining.name}
        source={defining.source}
        revision={query.data.revision}
        onDisk={defining.problems}
        away={away}
        onClose={onClose}
        onShowCode={onShowCode}
      />
    );
  }
  return (
    <Shell workflow={workflow} onClose={onClose}>
      <DialogPanel>
        <p className="text-sm text-muted-foreground" role="status">
          {query.data
            ? gt`No file defines ${{ name: workflow }} any more.`
            : query.error
              ? query.error
              : gt`Loading the workflow files…`}
        </p>
      </DialogPanel>
    </Shell>
  );
}

function Shell({
  workflow,
  file,
  busy = false,
  onClose,
  onKeyDown,
  children,
}: {
  readonly workflow: string;
  readonly file?: string;
  readonly busy?: boolean;
  readonly onClose: () => void;
  readonly onKeyDown?: (event: KeyboardEvent<HTMLDivElement>) => void;
  readonly children: ReactNode;
}) {
  const gt = useGT();
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) onClose();
      }}
    >
      <DialogPopup className="max-w-3xl" showCloseButton={!busy} onKeyDown={onKeyDown}>
        <DialogHeader>
          <div className="flex min-w-0 items-center gap-2 pe-8">
            <WorkflowChip name={workflow} />
            <DialogTitle className="min-w-0">{gt`Edit ${{ name: workflow }}`}</DialogTitle>
          </div>
          {file === undefined ? null : (
            <DialogDescription>
              <T>
                A change here rewrites that value in{" "}
                <code className="font-mono text-foreground">
                  <Var>{file}</Var>
                </code>
                . Values the file works out in code stay there.
              </T>
            </DialogDescription>
          )}
        </DialogHeader>
        {children}
      </DialogPopup>
    </Dialog>
  );
}

function EditForm({
  environmentId,
  workflow,
  file,
  source,
  revision,
  onDisk,
  away,
  onClose,
  onShowCode,
}: {
  readonly environmentId: EnvironmentId;
  readonly workflow: string;
  readonly file: string;
  readonly source: string;
  readonly revision: number;
  /** Why the file on disk is not what runs, when it is not. */
  readonly onDisk: ReadonlyArray<WorkflowDefinitionProblem>;
  readonly away: string | null;
  readonly onClose: () => void;
  readonly onShowCode: (file: string, line?: number) => void;
}) {
  const gt = useGT();
  const canSave = useAtomValue(
    serverEnvironment.saveWorkflowDefinition.permissionAtom(environmentId),
  );
  const save = useAtomCommand(serverEnvironment.saveWorkflowDefinition, {
    label: "workflow definition save",
  });
  // The same bookkeeping as the code editor: what the draft started from, the file as last seen,
  // and a change on disk that landed under the person's edits.
  const [baseline, setBaseline] = useState(source);
  const [seen, setSeen] = useState(source);
  const [staleAt, setStaleAt] = useState<DiskChange | null>(null);
  const [edited, setEdited] = useState<string | null>(null);
  const [problems, setProblems] = useState<ReadonlyArray<WorkflowDefinitionProblem>>([]);
  const [written, setWritten] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const [savingText, setSavingText] = useState<string | null>(null);
  const [seenRevision, setSeenRevision] = useState(revision);
  // Set once the draft is saved or dropped, so closing does not ask about it again.
  const released = useRef(false);
  const saving = savingText !== null;
  const stale = staleAt !== null;
  const offline = away !== null;
  const dirty = edited !== null && edited !== baseline;
  const adopt = () => {
    setBaseline(source);
    setEdited(null);
    setProblems([]);
    setStaleAt(null);
  };
  if (source !== seen) {
    setSeen(source);
    const change = diskChange({ source, baseline, dirty, saving: savingText });
    if (change === "stale") setStaleAt({ source });
    else if (change === "settle") setStaleAt(null);
    else if (change === "follow") adopt();
  }
  if (revision !== seenRevision) {
    setSeenRevision(revision);
    if (written && onDisk.length === 0) setProblems([]);
  }
  const draftText = edited ?? baseline;
  const editable = canSave || dirty;
  const change = (next: string) => {
    if (stale && !saving && next === baseline) adopt();
    else setEdited(next);
  };

  const discard = async () =>
    (await (requestConfirmDialog(gt`Leave without saving? Your changes to this file are lost.`, {
      variant: "destructive",
    }) ?? Promise.resolve(false))) === true;
  const close = async () => {
    if (saving) return;
    if (dirty && !(await discard())) return;
    released.current = true;
    onClose();
  };
  const saveNow = async () => {
    if (!dirty || saving || offline || !canSave || edited === null) return;
    const overwrote = staleAt;
    setSavingText(edited);
    setFailure(null);
    const result = await save({ environmentId, input: { name: file, source: edited } });
    setSavingText(null);
    if (result._tag === "Failure") {
      if (!isAtomCommandInterrupted(result)) setFailure(String(squashAtomCommandFailure(result)));
      return;
    }
    setProblems(result.value.problems);
    setWritten(result.value.changed);
    if (!result.value.changed) return;
    // Saved and loading cleanly: nothing is left to show here.
    if (result.value.problems.length === 0) {
      released.current = true;
      return onClose();
    }
    setBaseline(edited);
    setStaleAt((now) => staleAfterSave(now, overwrote));
  };
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const mac = isMacPlatform(navigator.platform);
    if (event.key.toLowerCase() !== "s" || !(mac ? event.metaKey : event.ctrlKey)) return;
    event.preventDefault();
    void saveNow();
  };
  // Leaving the page with an unsaved draft asks first, as the code editor does.
  useBlocker({
    shouldBlockFn: async () => dirty && !released.current && !(await discard()),
    enableBeforeUnload: () => dirty && !released.current,
  });

  const form = readDefinitionForm(draftText);
  const scope = file.includes("/") ? file.slice(0, file.indexOf("/")) : undefined;
  const parsed = form.ok
    ? (form.workflows.find((candidate) => scopedWorkflowName(scope, candidate.name) === workflow) ??
      null)
    : null;
  const showCode = (line?: number) => onShowCode(file, line);
  const status = offline
    ? gt`Not connected`
    : !canSave
      ? gt`Read-only`
      : saving
        ? gt`Checking…`
        : dirty
          ? gt`Unsaved changes`
          : null;

  return (
    <Shell
      workflow={workflow}
      file={file}
      busy={saving}
      onClose={() => void close()}
      onKeyDown={onKeyDown}
    >
      <DialogPanel>
        {offline ? (
          <p role="status" className="rounded-md border px-3 py-2 text-xs text-muted-foreground">
            {gt`${{ name: away }} is not connected. What you write here stays, and saves once it is back.`}
          </p>
        ) : null}
        {stale ? (
          <div
            role="status"
            className="flex items-center gap-3 rounded-md border px-3 py-2 text-xs"
          >
            <span className="min-w-0 flex-1 text-muted-foreground">
              <T>The file changed on disk while you were editing. Saving replaces that change.</T>
            </span>
            <Button size="xs" variant="outline" disabled={saving} onClick={adopt}>
              <T>Load the file and drop my changes</T>
            </Button>
          </div>
        ) : null}
        {onDisk.length > 0 && problems.length === 0 ? (
          <WorkflowProblemList
            className={PROBLEMS_IN_PANEL}
            title={gt`The file on disk does not load. The last version that did keeps running.`}
            problems={onDisk}
          />
        ) : null}
        {problems.length > 0 ? (
          <WorkflowProblemList
            className={PROBLEMS_IN_PANEL}
            title={
              written
                ? gt`Saved, but it does not run yet.`
                : gt`Not saved. Nothing changed on the server.`
            }
            problems={problems}
          />
        ) : null}
        {failure === null ? null : (
          <WorkflowProblemList
            className={PROBLEMS_IN_PANEL}
            title={gt`Could not save`}
            problems={[{ message: failure }]}
          />
        )}
        {!form.ok ? (
          <p className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
            <T>
              The form cannot read this file until it parses: <Var>{form.message}</Var>
            </T>
            {form.line === null ? null : <ShowCode line={form.line} onShowCode={showCode} />}
          </p>
        ) : parsed === null ? (
          <p className="text-sm text-muted-foreground">
            <T>
              The form cannot find this workflow in the file. Its name may be worked out in code.
            </T>
          </p>
        ) : (
          <WorkflowSettings
            environmentId={environmentId}
            workflow={parsed}
            inFolder={scope !== undefined}
            source={draftText}
            editable={editable}
            onChange={change}
            onShowCode={showCode}
          />
        )}
      </DialogPanel>
      <DialogFooter className="sm:items-center">
        <Button variant="ghost" className="sm:me-auto" onClick={() => showCode(parsed?.line)}>
          <CodeIcon />
          <T>Open the code</T>
        </Button>
        {status === null ? null : (
          <span className="text-center text-xs text-muted-foreground sm:text-start" role="status">
            {status}
          </span>
        )}
        <Button variant="ghost" disabled={saving} onClick={() => void close()}>
          <T>Cancel</T>
        </Button>
        {canSave ? (
          <Button disabled={!dirty || saving || offline} onClick={() => void saveNow()}>
            {saving ? <Spinner size="xs" /> : null}
            <T context="verb, save the workflow file">Save</T>
          </Button>
        ) : null}
      </DialogFooter>
    </Shell>
  );
}
