import { useAtomValue } from "@effect/atom-react";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  workflowPayloadFields,
  workflowPayloadFromValues,
  workflowPayloadInitialValues,
  type WorkflowPayloadField,
  type WorkflowPayloadValues,
} from "@t3tools/client-runtime/workflow-catalog";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { WorkflowSummary } from "@t3tools/contracts/workflow";
import type * as Schema from "effect/Schema";
import { T, useGT } from "gt-react";
import { PlayIcon } from "lucide-react";
import { useId, useState } from "react";

import { randomUUID } from "../../lib/utils";
import { recordBehavior } from "../../state/behaviorLog";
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
import { Input } from "../ui/input";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Spinner } from "../ui/spinner";
import { Switch } from "../ui/switch";
import { Textarea } from "../ui/textarea";

const NONE = "";

/** Starts one run of a workflow with a payload filled in by hand, then hands over its id. */
export function WorkflowStartDialog({
  environmentId,
  workflow,
  onClose,
  onStarted,
}: {
  readonly environmentId: EnvironmentId;
  readonly workflow: WorkflowSummary;
  readonly onClose: () => void;
  readonly onStarted: (runId: string) => void;
}) {
  const gt = useGT();
  const formId = useId();
  const fields = workflowPayloadFields(workflow.payload);
  const [values, setValues] = useState<WorkflowPayloadValues>(() =>
    fields === null ? {} : workflowPayloadInitialValues(fields, new Date().toISOString()),
  );
  // Null while the form is used. A payload with no form has only this.
  const [json, setJson] = useState<string | null>(() => (fields === null ? "{}" : null));
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const allowed = useAtomValue(serverEnvironment.startWorkflowRun.permissionAtom(environmentId));
  const start = useAtomCommand(serverEnvironment.startWorkflowRun, {
    label: "workflow start",
    reportFailure: false,
  });
  const set = (name: string, value: string | boolean) => {
    setProblem(null);
    setValues((current) => ({ ...current, [name]: value }));
  };
  const read = (): { readonly ok: true; readonly input: unknown } | { readonly ok: false } => {
    if (json !== null) {
      try {
        return { ok: true, input: JSON.parse(json) as unknown };
      } catch {
        setProblem(gt`That is not valid JSON.`);
        return { ok: false };
      }
    }
    const result = workflowPayloadFromValues(fields ?? [], values);
    if (result.ok) return { ok: true, input: result.value };
    const field = result.field;
    setProblem(
      result.problem === "required"
        ? gt`${{ field }} is required.`
        : result.problem === "number"
          ? gt`${{ field }} needs a number.`
          : gt`${{ field }} is not valid JSON.`,
    );
    return { ok: false };
  };
  const editAsJson = () => {
    const result = read();
    if (!result.ok) return;
    setJson(JSON.stringify(result.input, null, 2));
  };
  const submit = async () => {
    if (busy || !allowed) return;
    const payload = read();
    if (!payload.ok) return;
    setBusy(true);
    setProblem(null);
    const result = await start({
      environmentId,
      input: {
        workflow: workflow.name,
        input: payload.input as Schema.Json,
        // A key per click: every Run is a run of its own, and a refused one is not kept.
        idempotencyKey: randomUUID(),
      },
    });
    setBusy(false);
    if (result._tag === "Success") {
      recordBehavior("workflows_page.run_submitted", {
        environmentId,
        data: { workflow: workflow.name, input: json === null ? "form" : "json" },
      });
      return onStarted(result.value.runId);
    }
    if (!isAtomCommandInterrupted(result)) setProblem(String(squashAtomCommandFailure(result)));
  };

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) onClose();
      }}
    >
      <DialogPopup showCloseButton={!busy}>
        <form
          className="flex min-h-0 flex-col"
          onSubmit={(event) => {
            event.preventDefault();
            void submit();
          }}
        >
          <DialogHeader>
            <DialogTitle>{gt`Run ${{ name: workflow.name }}`}</DialogTitle>
            <DialogDescription>
              {gt`Version ${{ version: workflow.version }}. Every click starts a new run.`}
            </DialogDescription>
          </DialogHeader>
          <DialogPanel>
            <div className="space-y-4">
              {json !== null ? (
                <label className="block space-y-1.5 text-sm">
                  <span className="block">
                    <T>Input</T>
                  </span>
                  <Textarea
                    autoFocus
                    rows={8}
                    value={json}
                    disabled={busy}
                    onChange={(event) => {
                      setProblem(null);
                      setJson(event.target.value);
                    }}
                  />
                  {fields === null ? (
                    <span className="block text-xs text-muted-foreground">
                      <T>This workflow's input has no form here. Write it as JSON.</T>
                    </span>
                  ) : null}
                </label>
              ) : fields !== null && fields.length === 0 ? (
                <p className="text-sm text-muted-foreground">
                  <T>This workflow takes no input.</T>
                </p>
              ) : (
                (fields ?? []).map((field, index) => (
                  <PayloadField
                    key={field.name}
                    id={`${formId}-${field.name}`}
                    field={field}
                    value={values[field.name]}
                    disabled={busy}
                    autoFocus={index === 0}
                    onChange={(value) => set(field.name, value)}
                  />
                ))
              )}
              {problem === null ? null : (
                <p className="text-xs text-destructive" role="alert">
                  {problem}
                </p>
              )}
            </div>
          </DialogPanel>
          <DialogFooter>
            {fields === null || fields.length === 0 ? null : (
              <button
                type="button"
                disabled={busy}
                className="mr-auto cursor-pointer self-center text-xs text-muted-foreground underline underline-offset-2 hover:text-foreground"
                onClick={() => (json === null ? editAsJson() : setJson(null))}
              >
                {json === null ? <T>Edit as JSON</T> : <T>Back to the form</T>}
              </button>
            )}
            <Button type="button" variant="ghost" disabled={busy} onClick={onClose}>
              <T>Cancel</T>
            </Button>
            <Button type="submit" disabled={busy || !allowed}>
              {busy ? <Spinner size="xs" /> : <PlayIcon />}
              <T context="start a workflow run">Run</T>
            </Button>
          </DialogFooter>
        </form>
      </DialogPopup>
    </Dialog>
  );
}

function PayloadField({
  id,
  field,
  value,
  disabled,
  autoFocus,
  onChange,
}: {
  readonly id: string;
  readonly field: WorkflowPayloadField;
  readonly value: string | boolean | undefined;
  readonly disabled: boolean;
  readonly autoFocus: boolean;
  readonly onChange: (value: string | boolean) => void;
}) {
  const gt = useGT();
  const text = typeof value === "string" ? value : "";
  const label = (
    <span className="flex items-baseline gap-1.5">
      <span className="font-mono text-xs font-medium">{field.name}</span>
      <span className="text-xs text-muted-foreground">
        {field.required ? (
          <T context="a form field that must be filled">required</T>
        ) : (
          <T context="a form field that may be left blank">optional</T>
        )}
      </span>
    </span>
  );
  const hint =
    field.description === null ? null : (
      <span className="block text-xs text-muted-foreground">{field.description}</span>
    );
  if (field.kind === "boolean") {
    return (
      <div className="space-y-1">
        <div className="flex items-center justify-between gap-3">
          <label htmlFor={id}>{label}</label>
          <Switch
            id={id}
            checked={value === true}
            disabled={disabled}
            onCheckedChange={(checked) => onChange(Boolean(checked))}
          />
        </div>
        {hint}
      </div>
    );
  }
  if (field.kind === "choice") {
    return (
      <div className="space-y-1.5">
        <label htmlFor={id} className="block">
          {label}
        </label>
        <Select
          value={text}
          disabled={disabled}
          onValueChange={(next) => onChange(typeof next === "string" ? next : NONE)}
        >
          <SelectTrigger id={id} size="sm" autoFocus={autoFocus}>
            <SelectValue>
              {text === NONE ? (
                <span className="text-muted-foreground">{gt`Leave blank`}</span>
              ) : (
                text
              )}
            </SelectValue>
          </SelectTrigger>
          <SelectPopup>
            {field.required ? null : (
              <SelectItem value={NONE}>
                <span className="text-muted-foreground">{gt`Leave blank`}</span>
              </SelectItem>
            )}
            {field.options.map((option) => (
              <SelectItem key={option} value={option}>
                {option}
              </SelectItem>
            ))}
          </SelectPopup>
        </Select>
        {hint}
      </div>
    );
  }
  return (
    <div className="space-y-1.5">
      <label htmlFor={id} className="block">
        {label}
      </label>
      {field.kind === "json" ? (
        <Textarea
          id={id}
          autoFocus={autoFocus}
          rows={3}
          placeholder="JSON"
          value={text}
          disabled={disabled}
          onChange={(event) => onChange(event.target.value)}
        />
      ) : (
        <Input
          id={id}
          autoFocus={autoFocus}
          inputMode={
            field.kind === "number" ? "decimal" : field.kind === "integer" ? "numeric" : undefined
          }
          placeholder={field.required ? undefined : gt`Leave blank`}
          value={text}
          disabled={disabled}
          onChange={(event) => onChange(event.target.value)}
        />
      )}
      {hint}
    </div>
  );
}
