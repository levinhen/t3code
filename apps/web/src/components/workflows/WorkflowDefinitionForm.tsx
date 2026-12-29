import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { RuntimeMode } from "@t3tools/contracts/providerPolicy";
import { createModelSelection } from "@t3tools/shared/model";
import { T, useGT, useLocale, useMessages, Var } from "gt-react";
import { CodeIcon, PlusIcon, XIcon } from "lucide-react";
import { useId, useState, type ComponentProps, type ReactNode } from "react";

import { useEnvironmentSettings } from "../../hooks/useSettings";
import { getCustomModelOptionsByInstance, selectsPlanAgent } from "../../modelSelection";
import {
  getDefaultProviderInstanceModel,
  providerInstanceEntriesFor,
} from "../../providerInstances";
import { useProjects } from "../../state/entities";
import { EMPTY_SERVER_PROVIDERS, serverEnvironment } from "../../state/server";
import { ProviderModelPicker } from "../chat/ProviderModelPicker";
import { runtimeModeConfig, runtimeModeOptions } from "../chat/runtimeModeConfig";
import { TraitsPicker } from "../chat/TraitsPicker";
import { SETTINGS_PICKER_TRIGGER_CLASSNAME } from "../settings/settingsLayout";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Textarea } from "../ui/textarea";
import { Toggle, ToggleGroup } from "../ui/toggle-group";
import {
  setOption,
  setTriggers,
  sourceOf,
  type FieldJson,
  type FieldValue,
  type FormAgentStep,
  type FormTrigger,
  type FormWorkflow,
  type OptionsObject,
} from "./workflowFields";

// Durations as a workflow file writes them, which stay in English in every language.
const DURATION_EXAMPLE = "1 hour";
const QUIET_EXAMPLE = "30 minutes";
const DEFAULT_RESUME_AFTER = "5 minutes, 20 minutes, 80 minutes";

/** A key per item that holds while its options are typed into: its name, and which of that name. */
const byName = <A extends { readonly name: string }>(items: ReadonlyArray<A>) => {
  const seen = new Map<string, number>();
  return items.map((item) => {
    const count = seen.get(item.name) ?? 0;
    seen.set(item.name, count + 1);
    return { key: `${item.name}#${count}`, item };
  });
};

export interface DefinitionEdit {
  readonly source: string;
  readonly editable: boolean;
  readonly onChange: (next: string) => void;
  /** Leave the form for the file's code, at `line`. */
  readonly onShowCode: (line: number) => void;
}
type Edit = DefinitionEdit;

export function ShowCode({
  line,
  onShowCode,
}: {
  readonly line: number;
  readonly onShowCode: (line: number) => void;
}) {
  const gt = useGT();
  return (
    <Button
      size="xs"
      variant="ghost"
      aria-label={gt`Open line ${{ line }} in the code`}
      onClick={() => onShowCode(line)}
    >
      <CodeIcon />
      <T>
        Line <Var>{line}</Var>
      </T>
    </Button>
  );
}

/**
 * The standard options of one workflow in a definitions file, as a form. Each change is written
 * into the file's text and saved with it.
 */
export function WorkflowSettings({
  environmentId,
  workflow,
  inFolder,
  ...edit
}: Edit & {
  readonly environmentId: EnvironmentId;
  readonly workflow: FormWorkflow;
  readonly inFolder: boolean;
}) {
  const { options } = workflow;
  return (
    <div className="space-y-5">
      {options === null ? (
        <p className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
          <T>Its options are worked out in code.</T>
          <ShowCode line={workflow.line} onShowCode={edit.onShowCode} />
        </p>
      ) : (
        <div className="space-y-3">
          <Row label={<T>Triggers</T>}>
            <Triggers workflow={workflow} options={options} {...edit} />
          </Row>
          <Row
            label={<T context="how many runs of a workflow go on at once">Concurrency</T>}
            hint={<T>Runs past this many wait in line. Empty: no limit.</T>}
          >
            <NumberOption options={options} name="concurrency" min={1} {...edit} />
          </Row>
          <Row
            label={<T context="a workflow's version number">Version</T>}
            hint={
              <T>
                A run keeps the version it started with, and cannot go on once no file defines that
                version.
              </T>
            }
          >
            <NumberOption options={options} name="version" min={1} required {...edit} />
          </Row>
          <Row
            label={<T>Retry a failed step after</T>}
            hint={<T>Comma-separated. Empty: 5 minutes, 20 minutes, 80 minutes.</T>}
          >
            <DurationsOption options={options} name="resumeAfter" {...edit} />
          </Row>
        </div>
      )}
      {workflow.agents.length === 0 ? null : (
        <section className="space-y-2 border-t pt-4">
          <h3 className="text-xs font-medium text-muted-foreground">
            <T>Agent steps</T>
          </h3>
          {byName(workflow.agents).map(({ key, item: step }) => (
            <AgentStep
              key={key}
              environmentId={environmentId}
              step={step}
              inFolder={inFolder}
              {...edit}
            />
          ))}
        </section>
      )}
    </div>
  );
}

function Row({
  label,
  hint,
  children,
}: {
  readonly label: ReactNode;
  readonly hint?: ReactNode;
  readonly children: ReactNode;
}) {
  const labelId = useId();
  return (
    <div
      role="group"
      aria-labelledby={labelId}
      className="grid gap-1.5 sm:grid-cols-[10rem_minmax(0,1fr)] sm:items-start"
    >
      <div id={labelId} className="pt-1 text-xs font-medium text-muted-foreground">
        {label}
      </div>
      <div className="min-w-0 space-y-1">
        {children}
        {hint === undefined ? null : <p className="text-xs text-muted-foreground">{hint}</p>}
      </div>
    </div>
  );
}

/** A value the file works out in code: shown, and opened in Code to change. */
function InCode({
  written,
  onShowCode,
}: {
  readonly written: { readonly text: string; readonly line: number };
  readonly onShowCode: (line: number) => void;
}) {
  return (
    <button
      type="button"
      onClick={() => onShowCode(written.line)}
      className="flex w-full min-w-0 cursor-pointer items-center gap-2 rounded-md border border-dashed px-2 py-1 text-start hover:bg-accent/50 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
    >
      <CodeIcon className="size-3.5 shrink-0 text-muted-foreground" />
      <span className="min-w-0 flex-1 truncate font-mono text-xs">
        {written.text.replace(/\s+/g, " ")}
      </span>
    </button>
  );
}

/** For a value a top-level const gives: where it comes from, and a way to change only this use. */
function SharedNote({
  written,
  onDetach,
  editable,
}: {
  readonly written: Extract<FieldValue, { kind: "shared" }>;
  readonly onDetach: () => void;
  readonly editable: boolean;
}) {
  return (
    <p className="flex flex-wrap items-center gap-x-2 text-xs text-muted-foreground">
      <span>
        {written.uses > 1 ? (
          <T>
            From{" "}
            <code className="font-mono text-foreground">
              <Var>{written.name}</Var>
            </code>
            , used in <Var>{written.uses}</Var> places. A change here changes them all.
          </T>
        ) : (
          <T>
            From{" "}
            <code className="font-mono text-foreground">
              <Var>{written.name}</Var>
            </code>
            .
          </T>
        )}
      </span>
      {editable ? (
        <button
          type="button"
          className="cursor-pointer text-foreground underline-offset-2 hover:underline"
          onClick={onDetach}
        >
          <T>Change only here</T>
        </button>
      ) : null}
    </p>
  );
}

/** What a field shows, or how to reach it when the form cannot write it. */
function fieldOf(options: OptionsObject, name: string, edit: Edit) {
  const written = options.fields[name]?.written;
  const write = (value: FieldJson | undefined) =>
    edit.onChange(setOption(edit.source, options, name, value));
  const note =
    written?.kind === "shared" ? (
      <SharedNote
        written={written}
        editable={edit.editable}
        onDetach={() =>
          edit.onChange(setOption(edit.source, options, name, written.value, { here: true }))
        }
      />
    ) : null;
  const code =
    written?.kind === "code" ? <InCode written={written} onShowCode={edit.onShowCode} /> : null;
  return {
    written,
    value: written?.kind === "code" ? undefined : written?.value,
    write,
    note,
    code,
  };
}

function TextOption({
  options,
  name,
  multiline = false,
  required = false,
  placeholder,
  ...edit
}: Edit & {
  readonly options: OptionsObject;
  readonly name: string;
  readonly multiline?: boolean;
  readonly required?: boolean;
  readonly placeholder?: string;
}) {
  const field = fieldOf(options, name, edit);
  if (field.code) return field.code;
  if (field.value !== undefined && typeof field.value !== "string") {
    return (
      <InCode
        written={{ text: sourceOf(field.value), line: field.written?.line ?? options.line }}
        onShowCode={edit.onShowCode}
      />
    );
  }
  const value = field.value ?? "";
  const change = (next: string) => field.write(next === "" && !required ? undefined : next);
  return (
    <>
      {multiline ? (
        <Textarea
          className="max-h-80 overflow-y-auto"
          value={value}
          placeholder={placeholder}
          disabled={!edit.editable}
          onChange={(event) => change(event.target.value)}
        />
      ) : (
        <Input
          size="sm"
          value={value}
          placeholder={placeholder}
          disabled={!edit.editable}
          onChange={(event) => change(event.target.value)}
        />
      )}
      {field.note}
    </>
  );
}

/** Writes only whole numbers of at least `min`, but lets the box sit empty or half-typed until blur. */
function IntegerInput({
  value,
  min,
  onValue,
  onEmpty,
  ...props
}: Omit<ComponentProps<typeof Input>, "value" | "onChange" | "type" | "size"> & {
  readonly value: number | null;
  readonly min: number;
  readonly onValue: (next: number) => void;
  readonly onEmpty?: () => void;
}) {
  const [typed, setTyped] = useState<string | null>(null);
  return (
    <Input
      {...props}
      size="sm"
      type="number"
      inputMode="numeric"
      min={min}
      step={1}
      value={typed ?? (value === null ? "" : String(value))}
      onChange={(event) => {
        const text = event.target.value.trim();
        setTyped(text);
        if (text === "") {
          onEmpty?.();
          return;
        }
        const next = Number(text);
        if (Number.isInteger(next) && next >= min) onValue(next);
      }}
      onBlur={() => setTyped(null)}
    />
  );
}

function NumberOption({
  options,
  name,
  min,
  required = false,
  ...edit
}: Edit & {
  readonly options: OptionsObject;
  readonly name: string;
  readonly min: number;
  readonly required?: boolean;
}) {
  const gt = useGT();
  const field = fieldOf(options, name, edit);
  if (field.code) return field.code;
  return (
    <>
      <IntegerInput
        className="w-28"
        min={min}
        placeholder={required ? undefined : gt({ context: "no limit on concurrent runs" })`None`}
        value={typeof field.value === "number" ? field.value : null}
        disabled={!edit.editable}
        onValue={field.write}
        {...(required ? {} : { onEmpty: () => field.write(undefined) })}
      />
      {field.note}
    </>
  );
}

function DurationsOption({
  options,
  name,
  ...edit
}: Edit & { readonly options: OptionsObject; readonly name: string }) {
  const field = fieldOf(options, name, edit);
  if (field.code) return field.code;
  const list = Array.isArray(field.value) ? field.value : null;
  if (
    field.value !== undefined &&
    (list === null || !list.every((item) => typeof item === "string"))
  ) {
    return (
      <InCode
        written={{ text: sourceOf(field.value), line: field.written?.line ?? options.line }}
        onShowCode={edit.onShowCode}
      />
    );
  }
  return (
    <>
      <Input
        size="sm"
        placeholder={DEFAULT_RESUME_AFTER}
        value={(list ?? []).join(", ")}
        disabled={!edit.editable}
        onChange={(event) => {
          const items = event.target.value
            .split(",")
            .map((item) => item.trim())
            .filter((item) => item !== "");
          field.write(items.length === 0 ? undefined : items);
        }}
      />
      {field.note}
    </>
  );
}

// ───────────────────────── triggers ─────────────────────────

const INTERVAL = /^(\d+)\s*(minute|hour|day)s?$/;
const UNITS = ["minute", "hour", "day"] as const;
type Unit = (typeof UNITS)[number];
const intervalText = (count: number, unit: Unit) => `${count} ${unit}${count === 1 ? "" : "s"}`;

function Triggers({
  workflow,
  options,
  ...edit
}: Edit & { readonly workflow: FormWorkflow; readonly options: OptionsObject }) {
  const gt = useGT();
  const { triggers, payload } = workflow;
  if (triggers === "code") {
    const field = options.fields.triggers;
    return field?.written.kind === "code" ? (
      <InCode written={field.written} onShowCode={edit.onShowCode} />
    ) : null;
  }
  const list = triggers ?? [];
  const write = (next: ReadonlyArray<FormTrigger>) =>
    edit.onChange(setTriggers(edit.source, options, next));
  const replace = (index: number, trigger: FormTrigger) =>
    write(list.map((item, at) => (at === index ? trigger : item)));
  return (
    <div className="space-y-1.5">
      {list.length === 0 ? (
        <p className="pt-1 text-xs text-muted-foreground">
          <T>None. It runs when started by hand.</T>
        </p>
      ) : (
        list.map((trigger, index) => (
          // oxlint-disable-next-line react/no-array-index-key -- a trigger is its place in the list; its text changes as it is typed into
          <div key={index} className="flex min-w-0 items-center gap-1.5">
            <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5">
              <TriggerEditor
                trigger={trigger}
                editable={edit.editable}
                onChange={(next) => replace(index, next)}
              />
            </div>
            {edit.editable ? (
              <Button
                size="icon-xs"
                variant="ghost"
                aria-label={gt`Remove this trigger`}
                onClick={() => write(list.filter((_, at) => at !== index))}
              >
                <XIcon />
              </Button>
            ) : null}
          </div>
        ))
      )}
      {!edit.editable ? null : payload === "tick" ? (
        <div className="flex flex-wrap gap-1.5">
          <Button
            size="xs"
            variant="outline"
            onClick={() => write([...list, { kind: "every", interval: "1 hour" }])}
          >
            <PlusIcon />
            <T context="add a trigger that runs a workflow at an interval">Every…</T>
          </Button>
          <Button
            size="xs"
            variant="outline"
            onClick={() => write([...list, { kind: "daily", time: "09:00", weekdays: null }])}
          >
            <PlusIcon />
            <T context="add a trigger that runs a workflow at a time each day">Daily at…</T>
          </Button>
        </div>
      ) : payload === "webhook" ? (
        <Button
          size="xs"
          variant="outline"
          onClick={() =>
            write([
              ...list,
              { kind: "webhook", name: list.length === 0 ? "hook" : `hook-${list.length + 1}` },
            ])
          }
        >
          <PlusIcon />
          <T>Webhook</T>
        </Button>
      ) : (
        <p className="text-xs text-muted-foreground">
          <T>
            A schedule needs the payload to be <code className="font-mono">T3.Tick</code>, and a
            webhook <code className="font-mono">T3.WebhookRequest</code>. This one takes its own
            fields, so change the payload in Code first.
          </T>
        </p>
      )}
    </div>
  );
}

function TriggerEditor({
  trigger,
  editable,
  onChange,
}: {
  readonly trigger: FormTrigger;
  readonly editable: boolean;
  readonly onChange: (next: FormTrigger) => void;
}) {
  const gt = useGT();
  const locale = useLocale();
  switch (trigger.kind) {
    case "every": {
      const parsed = INTERVAL.exec(trigger.interval.trim());
      const count = parsed ? Number(parsed[1]) : null;
      const unit = (parsed?.[2] ?? "hour") as Unit;
      return (
        <>
          <span className="text-xs">
            <T context="a workflow runs every N minutes/hours/days">Every</T>
          </span>
          {count === null ? (
            <Input
              size="sm"
              className="w-40"
              aria-label={gt`Interval`}
              value={trigger.interval}
              disabled={!editable}
              onChange={(event) => onChange({ kind: "every", interval: event.target.value })}
            />
          ) : (
            <>
              <IntegerInput
                className="w-20"
                min={1}
                aria-label={gt`Interval`}
                value={count}
                disabled={!editable}
                onValue={(next) => onChange({ kind: "every", interval: intervalText(next, unit) })}
              />
              <Select
                value={unit}
                onValueChange={(next) => {
                  if (next !== null)
                    onChange({ kind: "every", interval: intervalText(count, next) });
                }}
                disabled={!editable}
              >
                <SelectTrigger size="sm" className="w-auto" aria-label={gt`Unit`}>
                  <SelectValue>{unitLabel(unit, gt)}</SelectValue>
                </SelectTrigger>
                <SelectPopup>
                  {UNITS.map((option) => (
                    <SelectItem key={option} value={option}>
                      {unitLabel(option, gt)}
                    </SelectItem>
                  ))}
                </SelectPopup>
              </Select>
            </>
          )}
        </>
      );
    }
    case "daily": {
      const days = trigger.weekdays ?? [0, 1, 2, 3, 4, 5, 6];
      const dayName = new Intl.DateTimeFormat(locale, { weekday: "short" });
      return (
        <>
          <span className="text-xs">
            <T context="a workflow runs each day at a time">Daily at</T>
          </span>
          <Input
            size="sm"
            className="w-28"
            type="time"
            aria-label={gt`Time of day`}
            value={trigger.time}
            disabled={!editable}
            onChange={(event) => {
              if (event.target.value === "") return;
              onChange({ kind: "daily", time: event.target.value, weekdays: trigger.weekdays });
            }}
          />
          <ToggleGroup
            multiple
            size="xs"
            variant="outline"
            aria-label={gt`Days of the week`}
            value={days.map(String)}
            disabled={!editable}
            onValueChange={(next) => {
              const picked = next.map(Number).toSorted((left, right) => left - right);
              onChange({
                kind: "daily",
                time: trigger.time,
                weekdays: picked.length === 0 || picked.length === 7 ? null : picked,
              });
            }}
          >
            {[1, 2, 3, 4, 5, 6, 0].map((day) => (
              <Toggle key={day} value={String(day)}>
                {/* 2026-01-04 is a Sunday. */}
                {dayName.format(new Date(2026, 0, 4 + day))}
              </Toggle>
            ))}
          </ToggleGroup>
        </>
      );
    }
    case "webhook":
      return (
        <>
          <span className="text-xs">
            <T>Webhook</T>
          </span>
          <Input
            size="sm"
            className="w-40"
            aria-label={gt`Webhook name`}
            value={trigger.name}
            disabled={!editable}
            onChange={(event) => onChange({ kind: "webhook", name: event.target.value })}
          />
        </>
      );
    case "code":
      return (
        <code className="min-w-0 truncate rounded-md border border-dashed px-2 py-1 font-mono text-xs">
          {trigger.source}
        </code>
      );
  }
}

const unitLabel = (unit: Unit, gt: ReturnType<typeof useGT>) =>
  unit === "minute" ? gt`minutes` : unit === "hour" ? gt`hours` : gt`days`;

// ───────────────────────── agent steps ─────────────────────────

function AgentStep({
  environmentId,
  step,
  inFolder,
  ...edit
}: Edit & {
  readonly environmentId: EnvironmentId;
  readonly step: FormAgentStep;
  readonly inFolder: boolean;
}) {
  const gt = useGT();
  const m = useMessages();
  const { options } = step;
  const continues = options?.fields.thread !== undefined;
  return (
    <div className="rounded-md border">
      <div className="flex min-w-0 items-center gap-2 px-3 py-1.5">
        <span className="min-w-0 truncate font-mono text-xs font-medium">{step.name}</span>
        {continues ? (
          <span className="shrink-0 text-xs text-muted-foreground">
            <T>continues an earlier thread</T>
          </span>
        ) : null}
        <span className="flex-1" />
        <ShowCode line={step.line} onShowCode={edit.onShowCode} />
      </div>
      {options === null ? (
        <p className="border-t px-3 py-2 text-xs text-muted-foreground">
          <T>Its options are worked out in code.</T>
        </p>
      ) : (
        <div className="space-y-2.5 border-t px-3 py-2.5">
          {options.spreads ? (
            <p className="text-xs text-muted-foreground">
              <T>Some of its options come from an object spread into it in code.</T>
            </p>
          ) : null}
          {/* A continued thread keeps the model, project and modes it started with. */}
          {continues ? null : (
            <>
              <Row label={<T>Model</T>}>
                <ModelOption environmentId={environmentId} options={options} {...edit} />
              </Row>
              <Row label={<T>Project</T>}>
                <ProjectOption
                  environmentId={environmentId}
                  options={options}
                  inFolder={inFolder}
                  {...edit}
                />
              </Row>
              <Row
                label={
                  <T context="where an agent's files are: project folder or worktree">Workspace</T>
                }
              >
                <WorkspaceOption options={options} {...edit} />
              </Row>
              <Row label={<T context="what an agent may do without asking">Permissions</T>}>
                <ChoiceOption
                  options={options}
                  name="runtimeMode"
                  choices={runtimeModeOptions.map((mode: RuntimeMode) => ({
                    value: mode,
                    label: m(runtimeModeConfig[mode].label),
                  }))}
                  {...edit}
                />
              </Row>
              <Row label={<T context="default or plan mode for an agent">Mode</T>}>
                <ChoiceOption
                  options={options}
                  name="interactionMode"
                  choices={[
                    { value: "default", label: gt({ context: "interaction mode" })`Default` },
                    { value: "plan", label: gt({ context: "interaction mode" })`Plan` },
                  ]}
                  {...edit}
                />
              </Row>
            </>
          )}
          <Row
            label={<T context="how long an agent step may take">Time limit</T>}
            hint={<T>Past it the thread is stopped and the step fails. Empty: none.</T>}
          >
            <TextOption options={options} name="timeout" placeholder={DURATION_EXAMPLE} {...edit} />
          </Row>
          <Row
            label={
              <T context="how long an agent may stay idle before it is asked for its result">
                Quiet for
              </T>
            }
            hint={
              <T>
                Lets it end turns and answer later, asking for the result only after this long with
                nothing happening. Empty: asks at once.
              </T>
            }
          >
            <TextOption options={options} name="quiet" placeholder={QUIET_EXAMPLE} {...edit} />
          </Row>
          {continues ? null : (
            <Row label={<T context="the title of an agent step's thread">Title</T>}>
              <TextOption
                options={options}
                name="title"
                placeholder={gt`Workflow and step name`}
                {...edit}
              />
            </Row>
          )}
          <Row label={<T context="what an agent step is told to do">Brief</T>}>
            <TextOption options={options} name="brief" multiline required {...edit} />
          </Row>
        </div>
      )}
    </div>
  );
}

function ChoiceOption({
  options,
  name,
  choices,
  ...edit
}: Edit & {
  readonly options: OptionsObject;
  readonly name: string;
  readonly choices: ReadonlyArray<{ readonly value: string; readonly label: string }>;
}) {
  const gt = useGT();
  const field = fieldOf(options, name, edit);
  if (field.code) return field.code;
  const value = typeof field.value === "string" ? field.value : "";
  const known = choices.some((choice) => choice.value === value);
  const unset = gt({
    context: "an agent step option left to the project's default",
  })`Project default`;
  return (
    <>
      <Select
        value={value}
        disabled={!edit.editable}
        onValueChange={(next) => {
          if (next !== null) field.write(next === "" ? undefined : next);
        }}
      >
        <SelectTrigger size="sm" className="w-auto min-w-40">
          <SelectValue>
            {value === ""
              ? unset
              : (choices.find((choice) => choice.value === value)?.label ?? value)}
          </SelectValue>
        </SelectTrigger>
        <SelectPopup>
          <SelectItem value="">{unset}</SelectItem>
          {choices.map((choice) => (
            <SelectItem key={choice.value} value={choice.value}>
              {choice.label}
            </SelectItem>
          ))}
          {known || value === "" ? null : <SelectItem value={value}>{value}</SelectItem>}
        </SelectPopup>
      </Select>
      {field.note}
    </>
  );
}

function ProjectOption({
  environmentId,
  options,
  inFolder,
  ...edit
}: Edit & {
  readonly environmentId: EnvironmentId;
  readonly options: OptionsObject;
  readonly inFolder: boolean;
}) {
  const gt = useGT();
  const projects = useProjects().filter(
    (project) => project.environmentId === environmentId && project.archivedAt == null,
  );
  const field = fieldOf(options, "project", edit);
  if (field.code) return field.code;
  const value = typeof field.value === "string" ? field.value : "";
  const named = projects.find((project) => project.workspaceRoot === value || project.id === value);
  const unset = inFolder
    ? gt({ context: "the project a workflows subfolder is named after" })`This folder's project`
    : gt({ context: "no project chosen for an agent step" })`Not set`;
  return (
    <>
      <Select
        value={named?.workspaceRoot ?? value}
        disabled={!edit.editable}
        onValueChange={(next) => {
          if (next !== null) field.write(next === "" ? undefined : next);
        }}
      >
        <SelectTrigger size="sm" className="w-auto min-w-40 max-w-full">
          <SelectValue>{value === "" ? unset : (named?.title ?? value)}</SelectValue>
        </SelectTrigger>
        <SelectPopup>
          <SelectItem value="">{unset}</SelectItem>
          {projects.map((project) => (
            <SelectItem key={project.id} value={project.workspaceRoot}>
              <span className="grid">
                <span>{project.title}</span>
                <span className="font-mono text-xs text-muted-foreground">
                  {project.workspaceRoot}
                </span>
              </span>
            </SelectItem>
          ))}
          {named !== undefined || value === "" ? null : (
            <SelectItem value={value}>{value}</SelectItem>
          )}
        </SelectPopup>
      </Select>
      {field.note}
    </>
  );
}

const WORKSPACE_TYPES = ["root", "worktree"] as const;

function WorkspaceOption({ options, ...edit }: Edit & { readonly options: OptionsObject }) {
  const gt = useGT();
  const field = fieldOf(options, "workspace", edit);
  if (field.code) return field.code;
  const value =
    typeof field.value === "object" && field.value !== null && !Array.isArray(field.value)
      ? (field.value as Readonly<Record<string, FieldJson>>)
      : null;
  const type = typeof value?.type === "string" ? value.type : "";
  if (field.value !== undefined && !(WORKSPACE_TYPES as ReadonlyArray<string>).includes(type)) {
    return (
      <InCode
        written={{ text: sourceOf(field.value), line: field.written?.line ?? options.line }}
        onShowCode={edit.onShowCode}
      />
    );
  }
  const labels: Record<string, string> = {
    "": gt({ context: "an agent step option left to the project's default" })`Project default`,
    root: gt`Project folder`,
    worktree: gt`New worktree`,
  };
  return (
    <>
      <div className="flex flex-wrap items-center gap-1.5">
        <Select
          value={type}
          disabled={!edit.editable}
          onValueChange={(next) => {
            if (next === null) return;
            field.write(
              next === ""
                ? undefined
                : next === "root"
                  ? { type: "root" }
                  : {
                      type: "worktree",
                      baseRef: typeof value?.baseRef === "string" ? value.baseRef : "main",
                    },
            );
          }}
        >
          <SelectTrigger size="sm" className="w-auto min-w-40">
            <SelectValue>{labels[type]}</SelectValue>
          </SelectTrigger>
          <SelectPopup>
            {["", ...WORKSPACE_TYPES].map((option) => (
              <SelectItem key={option} value={option}>
                {labels[option]}
              </SelectItem>
            ))}
          </SelectPopup>
        </Select>
        {type === "worktree" && value !== null ? (
          <>
            <span className="text-xs text-muted-foreground">
              <T context="the branch a new worktree starts from">from</T>
            </span>
            <Input
              size="sm"
              className="w-40"
              aria-label={gt`Base branch`}
              value={typeof value.baseRef === "string" ? value.baseRef : ""}
              disabled={!edit.editable}
              onChange={(event) => field.write({ ...value, baseRef: event.target.value })}
            />
          </>
        ) : null}
      </div>
      {field.note}
    </>
  );
}

const modelOf = (value: FieldJson | undefined) => {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  const { instanceId, model, options } = value as Readonly<Record<string, FieldJson>>;
  if (typeof instanceId !== "string" || typeof model !== "string") return null;
  const pairs = Array.isArray(options)
    ? options.flatMap((option) =>
        typeof option === "object" &&
        option !== null &&
        !Array.isArray(option) &&
        typeof (option as Record<string, FieldJson>).id === "string"
          ? [option as { readonly id: string; readonly value: string | boolean }]
          : [],
      )
    : [];
  return { instanceId: instanceId as ProviderInstanceId, model, options: pairs };
};

function ModelOption({
  environmentId,
  options,
  ...edit
}: Edit & { readonly environmentId: EnvironmentId; readonly options: OptionsObject }) {
  const gt = useGT();
  const settings = useEnvironmentSettings(environmentId);
  const providers =
    useAtomValue(serverEnvironment.providersValueAtom(environmentId)) ?? EMPTY_SERVER_PROVIDERS;
  const field = fieldOf(options, "model", edit);
  if (field.code) return field.code;
  const chosen = modelOf(field.value);
  if (field.value !== undefined && chosen === null) {
    return (
      <InCode
        written={{ text: sourceOf(field.value), line: field.written?.line ?? options.line }}
        onShowCode={edit.onShowCode}
      />
    );
  }
  const instanceEntries = providerInstanceEntriesFor(providers, settings, null);
  const fallback = instanceEntries.find((entry) => entry.enabled && entry.isAvailable);
  const instanceId = chosen?.instanceId ?? fallback?.instanceId ?? ("" as ProviderInstanceId);
  const model =
    chosen?.model ??
    (fallback ? (getDefaultProviderInstanceModel(providers, instanceId) ?? "") : "");
  const entry = instanceEntries.find((candidate) => candidate.instanceId === instanceId);
  const write = (selection: ReturnType<typeof createModelSelection>) =>
    field.write(
      selection.options && selection.options.length > 0
        ? {
            instanceId: selection.instanceId,
            model: selection.model,
            options: selection.options.map((option) => ({ id: option.id, value: option.value })),
          }
        : { instanceId: selection.instanceId, model: selection.model },
    );
  return (
    <>
      <div className="flex flex-wrap items-center gap-1.5">
        <ProviderModelPicker
          environmentId={environmentId}
          disabled={!edit.editable}
          activeInstanceId={instanceId}
          model={model}
          lockedProvider={null}
          instanceEntries={instanceEntries}
          modelOptionsByInstance={getCustomModelOptionsByInstance(
            settings,
            providers,
            instanceId,
            model,
          )}
          isComposerOwned={false}
          triggerClassName={SETTINGS_PICKER_TRIGGER_CLASSNAME}
          {...(chosen === null
            ? {
                triggerLabel: gt({
                  context: "an agent step's model left to the project's default",
                })`Project default`,
              }
            : {})}
          onInstanceModelChange={(nextInstance, nextModel) => {
            if (
              chosen !== null &&
              nextInstance === chosen.instanceId &&
              nextModel === chosen.model
            ) {
              return;
            }
            write(createModelSelection(nextInstance, nextModel));
          }}
        />
        {chosen !== null && entry !== undefined ? (
          <TraitsPicker
            provider={entry.driverKind}
            models={entry.models}
            model={chosen.model}
            modelOptions={chosen.options}
            allowPromptInjectedEffort={false}
            includePlanAgent={selectsPlanAgent(chosen.options)}
            disabled={!edit.editable}
            triggerClassName={SETTINGS_PICKER_TRIGGER_CLASSNAME}
            onModelOptionsChange={(next) =>
              write(createModelSelection(chosen.instanceId, chosen.model, next))
            }
          />
        ) : null}
        {chosen !== null && edit.editable && field.written?.kind !== "shared" ? (
          <Button size="xs" variant="ghost" onClick={() => field.write(undefined)}>
            <T>Use the project default</T>
          </Button>
        ) : null}
      </div>
      {field.note}
    </>
  );
}
