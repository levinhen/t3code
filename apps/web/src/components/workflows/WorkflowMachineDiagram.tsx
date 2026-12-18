import type {
  EnvironmentId,
  WorkflowMachine,
  WorkflowMachineState,
  WorkflowRun,
  WorkflowStep,
} from "@t3tools/contracts";
import {
  layoutWorkflowMachine,
  MACHINE_MARK_SIZE,
  type MachineMark,
  type MachineStateProgress,
  workflowMachineProgress,
} from "@t3tools/client-runtime/workflowMachine";
import type { WorkflowRunTone } from "@t3tools/client-runtime/workflows";
import { useGT } from "gt-react";
import {
  BotIcon,
  BracesIcon,
  CodeXmlIcon,
  HourglassIcon,
  MessageCircleQuestionIcon,
  MoonIcon,
  WorkflowIcon,
} from "lucide-react";
import { useId, type ReactNode } from "react";

import { cn } from "../../lib/utils";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";

const KIND_ICON: Record<WorkflowMachineState["kind"], typeof BotIcon> = {
  step: CodeXmlIcon,
  agent: BotIcon,
  ask: MessageCircleQuestionIcon,
  sleep: MoonIcon,
  wait: HourglassIcon,
  invoke: WorkflowIcon,
  code: BracesIcon,
};

// The timeline's own colours: blue for work under way, amber for a person's turn, done is quiet.
const TONE: Record<WorkflowRunTone | "plain" | "unvisited", string> = {
  plain: "border-border bg-card text-foreground",
  unvisited: "border-dashed border-border bg-transparent text-muted-foreground",
  done: "border-border bg-muted text-foreground",
  working: "border-info/70 bg-info/10 text-info-foreground ring-2 ring-info/20",
  input: "border-warning/70 bg-warning/10 text-warning-foreground ring-2 ring-warning/20",
  quiet: "border-muted-foreground/50 bg-background text-muted-foreground",
  failed: "border-destructive/70 bg-destructive/8 text-destructive",
};

/**
 * A workflow's states and the ways between them, as its file reads. With `progress`, the states a
 * run went through are filled in and the rest are dashed.
 */
export function WorkflowMachineDiagram({
  machine,
  progress,
  onState,
  className,
}: {
  readonly machine: WorkflowMachine;
  readonly progress?: ReadonlyMap<WorkflowMachineState, MachineStateProgress>;
  /** Picking a state; absent, the states are only shown. */
  readonly onState?: (state: WorkflowMachineState, progress: MachineStateProgress | null) => void;
  readonly className?: string;
}) {
  const gt = useGT();
  const arrow = useId();
  const words = {
    otherwise: gt({
      context: "the way a workflow takes when no condition before it holds",
    })`otherwise`,
    each: gt({ context: "a workflow step run once for every item of a list, at once" })`each item`,
  };
  const layout = layoutWorkflowMachine(machine.body, words);
  const kindWord: Record<WorkflowMachineState["kind"], string> = {
    step: gt({ context: "kind of workflow state" })`Code step`,
    agent: gt({ context: "kind of workflow state" })`Agent`,
    ask: gt({ context: "kind of workflow state" })`Question`,
    sleep: gt({ context: "kind of workflow state" })`Sleep`,
    wait: gt({ context: "kind of workflow state" })`Wait`,
    invoke: gt({ context: "kind of workflow state" })`Another workflow`,
    code: gt({ context: "kind of workflow state" })`Function with steps`,
  };
  const markWord = (mark: MachineMark) => {
    const word = {
      start: gt({ context: "where a workflow run begins" })`Start`,
      done: gt({ context: "how a workflow run ended" })`Finished`,
      stop: gt({ context: "how a workflow run ended" })`Stopped`,
      skip: gt({ context: "how a workflow run ended" })`Skipped`,
      break: gt({ context: "a workflow leaves the loop it is in" })`Leaves the loop`,
      continue: gt({ context: "a workflow goes round its loop again" })`Next round`,
    }[mark.kind];
    return mark.detail === null ? word : `${word}: ${mark.detail}`;
  };
  const live = layout.states.find((box) => {
    const tone = progress?.get(box.state)?.tone;
    return tone === "input" || tone === "working" || tone === "failed";
  });
  const liveCenter = live === undefined ? null : live.x + live.width / 2;
  return (
    <div
      role="group"
      aria-label={gt`States of ${{ name: machine.workflow }}`}
      className={cn("overflow-x-auto", className)}
      ref={(element) => {
        // A wide machine keeps the state the run is in on screen, each time that state changes.
        if (element !== null && liveCenter !== null) {
          element.scrollLeft = liveCenter - element.clientWidth / 2;
        }
      }}
    >
      <div className="relative" style={{ width: layout.width, height: layout.height }}>
        <svg
          aria-hidden
          width={layout.width}
          height={layout.height}
          className="absolute inset-0 overflow-visible"
        >
          <defs>
            <marker
              id={arrow}
              viewBox="0 0 6 6"
              refX="5.5"
              refY="3"
              markerWidth="6"
              markerHeight="6"
              orient="auto"
            >
              <path d="M0,0 L6,3 L0,6 z" className="fill-muted-foreground/70" />
            </marker>
          </defs>
          {layout.lines.map((line, index) => (
            <polyline
              // oxlint-disable-next-line react/no-array-index-key -- lines have no identity; the layout redraws them all.
              key={index}
              points={line.points.map((point) => point.join(",")).join(" ")}
              fill="none"
              strokeWidth={1.25}
              strokeLinejoin="round"
              className="stroke-muted-foreground/45"
              {...(line.arrow ? { markerEnd: `url(#${arrow})` } : {})}
            />
          ))}
          {layout.decisions.map((decision) => (
            <rect
              key={`${decision.x}:${decision.y}`}
              x={decision.x - 4.5}
              y={decision.y - 4.5}
              width={9}
              height={9}
              transform={`rotate(45 ${decision.x} ${decision.y})`}
              strokeWidth={1.25}
              className="fill-background stroke-muted-foreground/70"
            />
          ))}
          {layout.bars.map((bar) => (
            <line
              key={`${bar.x}:${bar.top}`}
              x1={bar.x}
              x2={bar.x}
              y1={bar.top}
              y2={bar.bottom}
              strokeWidth={3}
              strokeLinecap="round"
              className="stroke-muted-foreground/70"
            />
          ))}
          {layout.marks.map((mark) => (
            <g key={mark.id} transform={`translate(${mark.x} ${mark.y})`}>
              <title>{markWord(mark)}</title>
              <MarkShape kind={mark.kind} />
            </g>
          ))}
        </svg>
        {layout.labels.map((label) => {
          const text = typeof label.text === "string" ? label.text : words[label.text.word];
          return (
            <SharedTooltipTrigger
              key={`${label.x}:${label.y}`}
              label={text}
              render={
                <span
                  className={cn(
                    "absolute truncate text-3xs leading-3 text-muted-foreground",
                    typeof label.text === "string" && "font-mono",
                  )}
                  style={{ left: label.x, top: label.y - 10, width: Math.max(0, label.width) }}
                />
              }
            >
              {label.kind === "loop" ? `↻ ${text}` : text}
            </SharedTooltipTrigger>
          );
        })}
        {layout.states.map((box) => {
          const ran = progress?.get(box.state) ?? null;
          const Icon = KIND_ICON[box.state.kind];
          const tone = progress === undefined ? "plain" : ran === null ? "unvisited" : ran.tone;
          const title = [
            box.state.name,
            box.state.child === undefined
              ? kindWord[box.state.kind]
              : `${kindWord[box.state.kind]}: ${box.state.child}`,
            ran !== null && ran.steps.length > 1
              ? gt`ran ${{ count: ran.steps.length }} times`
              : null,
          ]
            .filter((part) => part !== null)
            .join(" · ");
          const body: ReactNode = (
            <>
              <Icon aria-hidden className="size-3 shrink-0 opacity-70" />
              <span className="min-w-0 truncate">{box.state.name}</span>
              {ran !== null && ran.steps.length > 1 ? (
                <span className="absolute -top-2 -right-2 rounded-full border bg-background px-1 text-4xs leading-3.5 text-muted-foreground tabular-nums">
                  ×{ran.steps.length}
                </span>
              ) : null}
            </>
          );
          const shared = cn(
            "absolute flex items-center gap-1.5 rounded-md border px-2 text-2xs leading-none",
            TONE[tone],
          );
          const style = { left: box.x, top: box.y, width: box.width, height: box.height };
          const still = onState === undefined || (progress !== undefined && ran === null);
          return (
            <SharedTooltipTrigger
              key={box.id}
              label={title}
              render={
                still ? (
                  <span className={shared} style={style} />
                ) : (
                  <button
                    type="button"
                    className={cn(
                      shared,
                      "cursor-pointer hover:border-foreground/40 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset focus-visible:outline-none",
                    )}
                    style={style}
                    onClick={() => onState(box.state, ran)}
                  />
                )
              }
            >
              {body}
            </SharedTooltipTrigger>
          );
        })}
      </div>
    </div>
  );
}

function MarkShape({ kind }: { readonly kind: MachineMark["kind"] }) {
  const r = MACHINE_MARK_SIZE / 2 - 1.5;
  switch (kind) {
    case "start":
      return <circle r={4.5} className="fill-foreground/70" />;
    case "done":
      return (
        <>
          <circle r={r} strokeWidth={1.25} className="fill-background stroke-foreground/70" />
          <circle r={r - 3} className="fill-foreground/70" />
        </>
      );
    case "stop":
    case "skip":
      return (
        <>
          <circle
            r={r}
            strokeWidth={1.25}
            className={
              kind === "stop"
                ? "fill-destructive/10 stroke-destructive/70"
                : "fill-background stroke-muted-foreground/70"
            }
          />
          <path
            d={kind === "stop" ? "M-3,-3 L3,3 M3,-3 L-3,3" : "M-3.5,3.5 L3.5,-3.5"}
            strokeWidth={1.5}
            strokeLinecap="round"
            className={kind === "stop" ? "stroke-destructive/80" : "stroke-muted-foreground/80"}
          />
        </>
      );
    case "break":
      return (
        <path
          d="M-6,0 L4,0 M1,-3 L4,0 L1,3 M6,-4.5 L6,4.5"
          fill="none"
          strokeWidth={1.5}
          strokeLinecap="round"
          strokeLinejoin="round"
          className="stroke-muted-foreground/80"
        />
      );
    case "continue":
      return (
        <path
          d="M4.5,-1.5 A4.5,4.5 0 1 0 3,3.5 M4.5,-5 L4.5,-1.5 L1,-1.5"
          fill="none"
          strokeWidth={1.5}
          strokeLinecap="round"
          strokeLinejoin="round"
          className="stroke-muted-foreground/80"
        />
      );
  }
}

/** The machine of a run's workflow at the run's version, as its server reads the file now. */
function useWorkflowMachine(
  environmentId: EnvironmentId,
  workflow: string,
  version: number | null,
): WorkflowMachine | null {
  const definition = useEnvironmentQuery(
    serverEnvironment.workflowDefinition({ environmentId, input: {} }),
  );
  const machines = (definition.data?.files ?? []).flatMap((file) => file.machines ?? []);
  return (
    machines.find(
      (machine) =>
        machine.workflow === workflow &&
        (version === null || machine.version === null || machine.version === version),
    ) ?? null
  );
}

/** A run's place in its workflow's machine, above its steps. Nothing when the file says nothing. */
export function WorkflowRunMachine({
  environmentId,
  run,
  steps,
  onStep,
}: {
  readonly environmentId: EnvironmentId;
  readonly run: WorkflowRun;
  readonly steps: ReadonlyArray<WorkflowStep>;
  /** Shows a step the run took, by name. */
  readonly onStep: (name: string) => void;
}) {
  const machine = useWorkflowMachine(environmentId, run.workflow, run.version);
  if (machine === null || machine.body.length === 0) return null;
  const progress = workflowMachineProgress(machine.body, steps, run.endedAt !== null);
  return (
    <WorkflowMachineDiagram
      machine={machine}
      progress={progress}
      className="mt-4 rounded-lg border bg-card/40"
      onState={(_, ran) => {
        const latest = ran?.steps.at(-1);
        if (latest !== undefined) onStep(latest.name);
      }}
    />
  );
}
