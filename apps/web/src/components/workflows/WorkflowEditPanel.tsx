import { useAtomValue } from "@effect/atom-react";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { WorkflowDefinitionFile, WorkflowDefinitionProblem } from "@t3tools/contracts/workflow";
import { scopedWorkflowName } from "@t3tools/shared/workflowScope";
import { useBlocker } from "@tanstack/react-router";
import { T, useGT, Var } from "gt-react";
import { CodeIcon } from "lucide-react";
import { useRef, useState, type KeyboardEvent } from "react";

import { requestConfirmDialog } from "../../confirmDialog";
import { isMacPlatform } from "../../lib/utils";
import { recordBehavior } from "../../state/behaviorLog";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { Button } from "../ui/button";
import { Spinner } from "../ui/spinner";
import { type DiskChange, diskChange, staleAfterSave } from "./WorkflowDefinitionEditor.logic";
import { ShowCode, WorkflowSettings } from "./WorkflowDefinitionForm";
import { readDefinitionForm } from "./workflowFields";
import { WorkflowProblemList } from "./WorkflowProblemList";

const PROBLEMS_IN_PANEL = "rounded-md border px-3";

// An unsaved draft outlives the panel: the card folds away while its environment reconnects.
const drafts = new Map<string, { readonly baseline: string; readonly edited: string }>();

/**
 * One workflow's standard options as a form under its card, written back into the file that
 * defines it and saved with the same check as the code editor.
 */
export default function WorkflowEditPanel({
  environmentId,
  workflow,
  file,
  revision,
  onClose,
  onShowCode,
}: {
  readonly environmentId: EnvironmentId;
  /** The workflow's full name, folder included. */
  readonly workflow: string;
  /** The file that defines it. */
  readonly file: WorkflowDefinitionFile;
  readonly revision: number;
  readonly onClose: () => void;
  /** Leave for the file's code, at `line` when one is given. */
  readonly onShowCode: (file: string, line?: number) => void;
}) {
  const gt = useGT();
  const canSave = useAtomValue(
    serverEnvironment.saveWorkflowDefinition.permissionAtom(environmentId),
  );
  const save = useAtomCommand(serverEnvironment.saveWorkflowDefinition, {
    label: "workflow definition save",
  });
  const { source, problems: onDisk } = file;
  const draftKey = `${environmentId}:${workflow}`;
  const [restored] = useState(() => drafts.get(draftKey));
  // The same bookkeeping as the code editor: what the draft started from, the file as last seen,
  // and a change on disk that landed under the person's edits.
  const [baseline, setBaseline] = useState(restored?.baseline ?? source);
  const [seen, setSeen] = useState(restored?.baseline ?? source);
  const [staleAt, setStaleAt] = useState<DiskChange | null>(null);
  const [edited, setEdited] = useState<string | null>(restored?.edited ?? null);
  const [problems, setProblems] = useState<ReadonlyArray<WorkflowDefinitionProblem>>([]);
  const [written, setWritten] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const [savingText, setSavingText] = useState<string | null>(null);
  const [seenRevision, setSeenRevision] = useState(revision);
  // Set once the draft is saved or dropped, so closing does not ask about it again.
  const released = useRef(false);
  const saving = savingText !== null;
  const stale = staleAt !== null;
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
    if (stale && !saving && next === baseline) {
      drafts.delete(draftKey);
      return adopt();
    }
    setEdited(next);
    if (next === baseline) drafts.delete(draftKey);
    else drafts.set(draftKey, { baseline, edited: next });
  };
  const release = () => {
    released.current = true;
    drafts.delete(draftKey);
  };

  const discard = async () =>
    (await (requestConfirmDialog(gt`Leave without saving? Your changes to this file are lost.`, {
      variant: "destructive",
    }) ?? Promise.resolve(false))) === true;
  const close = async () => {
    if (saving) return;
    if (dirty && !(await discard())) return;
    release();
    onClose();
  };
  const saveNow = async () => {
    if (!dirty || saving || !canSave || edited === null) return;
    const overwrote = staleAt;
    setSavingText(edited);
    setFailure(null);
    const result = await save({ environmentId, input: { name: file.name, source: edited } });
    setSavingText(null);
    if (result._tag === "Failure") {
      if (!isAtomCommandInterrupted(result)) setFailure(String(squashAtomCommandFailure(result)));
      return;
    }
    setProblems(result.value.problems);
    setWritten(result.value.changed);
    if (!result.value.changed) return;
    recordBehavior("workflow_form.saved", {
      environmentId,
      data: { workflow, problems: result.value.problems.length },
    });
    drafts.delete(draftKey);
    // Saved and loading cleanly: nothing is left to show here.
    if (result.value.problems.length === 0) {
      release();
      return onClose();
    }
    setBaseline(edited);
    setStaleAt((now) => staleAfterSave(now, overwrote));
  };
  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    const mac = isMacPlatform(navigator.platform);
    if (event.key.toLowerCase() !== "s" || !(mac ? event.metaKey : event.ctrlKey)) return;
    event.preventDefault();
    void saveNow();
  };
  // Leaving with an unsaved draft asks first, as the code editor does: another card's form, the
  // code, or another page.
  useBlocker({
    shouldBlockFn: async () => {
      if (!dirty || released.current) return false;
      if (!(await discard())) return true;
      drafts.delete(draftKey);
      return false;
    },
    enableBeforeUnload: () => dirty && !released.current,
  });

  const form = readDefinitionForm(draftText);
  const scope = file.name.includes("/") ? file.name.slice(0, file.name.indexOf("/")) : undefined;
  const parsed = form.ok
    ? (form.workflows.find((candidate) => scopedWorkflowName(scope, candidate.name) === workflow) ??
      null)
    : null;
  const showCode = (line?: number) => onShowCode(file.name, line);
  const status = !canSave
    ? gt`Read-only`
    : saving
      ? gt`Checking…`
      : dirty
        ? gt`Unsaved changes`
        : null;

  return (
    <section
      aria-label={gt`Edit ${{ name: workflow }}`}
      className="flex flex-col gap-3 border-t pt-3"
      onKeyDown={onKeyDown}
    >
      <p className="text-xs text-muted-foreground">
        <T>
          A change here rewrites that value in{" "}
          <code className="font-mono text-foreground">
            <Var>{file.name}</Var>
          </code>
          . Values the file works out in code stay there.
        </T>
      </p>
      {stale ? (
        <div role="status" className="flex items-center gap-3 rounded-md border px-3 py-2 text-xs">
          <span className="min-w-0 flex-1 text-muted-foreground">
            <T>The file changed on disk while you were editing. Saving replaces that change.</T>
          </span>
          <Button
            size="xs"
            variant="outline"
            disabled={saving}
            onClick={() => {
              drafts.delete(draftKey);
              adopt();
            }}
          >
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
          <T>The form cannot find this workflow in the file. Its name may be worked out in code.</T>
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
      {/* Stays in view while the form runs past the list's bottom; the margins undo the card's padding. */}
      <div className="sticky bottom-0 -mx-3 -mb-2.5 flex flex-wrap items-center gap-2 rounded-b-lg border-t bg-card px-3 py-2">
        <Button size="sm" variant="ghost" onClick={() => showCode(parsed?.line)}>
          <CodeIcon />
          <T>Open the code</T>
        </Button>
        <span className="flex-1" />
        {status === null ? null : (
          <span className="text-xs text-muted-foreground" role="status">
            {status}
          </span>
        )}
        <Button size="sm" variant="ghost" disabled={saving} onClick={() => void close()}>
          <T>Cancel</T>
        </Button>
        {canSave ? (
          <Button size="sm" disabled={!dirty || saving} onClick={() => void saveNow()}>
            {saving ? <Spinner size="xs" /> : null}
            <T context="verb, save the workflow file">Save</T>
          </Button>
        ) : null}
      </div>
    </section>
  );
}
