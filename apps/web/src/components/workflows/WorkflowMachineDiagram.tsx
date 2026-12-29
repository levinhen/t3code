import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { WorkflowRun, WorkflowStep } from "@t3tools/contracts/workflow";
import type { WorkflowMachine, WorkflowMachineEndOutcome } from "@t3tools/contracts/workflowMachine";
import { workflowMachineProgress } from "@t3tools/client-runtime/workflowMachine";
import { lazy, Suspense } from "react";

import { cn } from "../../lib/utils";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import type { WorkflowCanvasProps } from "./WorkflowCanvas";

const WorkflowCanvas = lazy(() => import("./WorkflowCanvas"));

function LazyCanvas(props: WorkflowCanvasProps) {
  return (
    <Suspense fallback={<div aria-hidden className={cn("h-40 w-full", props.className)} />}>
      <WorkflowCanvas {...props} />
    </Suspense>
  );
}

const ENDED: Partial<Record<WorkflowRun["status"], WorkflowMachineEndOutcome>> = {
  completed: "done",
  stopped: "stop",
  skipped: "skip",
};

/** A workflow's states and the ways between them, as its file reads. */
export function WorkflowMachineDiagram({
  machine,
  onLine,
  className,
}: {
  readonly machine: WorkflowMachine;
  /** Picking a state or a branch shows its line in the file; absent, the machine is only shown. */
  readonly onLine?: (line: number) => void;
  readonly className?: string;
}) {
  return (
    <LazyCanvas
      machine={machine}
      {...(onLine === undefined ? {} : { onLine })}
      {...(className === undefined ? {} : { className })}
    />
  );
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
    <LazyCanvas
      machine={machine}
      progress={progress}
      ended={ENDED[run.status] ?? null}
      maxHeight={340}
      className="mt-4 rounded-xl border bg-card/40"
      onState={(_, ran) => {
        const latest = ran.steps.at(-1);
        if (latest !== undefined) onStep(latest.name);
      }}
    />
  );
}
