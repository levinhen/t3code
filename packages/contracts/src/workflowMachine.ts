import * as Schema from "effect/Schema";

// A workflow is code, not a declared state machine: its machine is read from the file, so it is
// the file's structure (what can happen), while a run's steps say what did.

export const WorkflowMachineStateKind = Schema.Literals([
  "step",
  "agent",
  "ask",
  "sleep",
  "wait",
  "invoke",
  /** A function of the file that runs steps of its own, drawn as one state. */
  "code",
]);
export type WorkflowMachineStateKind = typeof WorkflowMachineStateKind.Type;

export const WorkflowMachineEndOutcome = Schema.Literals([
  "done",
  "stop",
  "skip",
  /** Leaves the loop it is in. */
  "break",
  /** Goes round the loop it is in again. */
  "continue",
]);
export type WorkflowMachineEndOutcome = typeof WorkflowMachineEndOutcome.Type;

export interface WorkflowMachineState {
  readonly type: "state";
  readonly kind: WorkflowMachineStateKind;
  /** As written, with what a template fills in shown as `{expression}`. */
  readonly name: string;
  /** The step names it runs as, `*` standing for what a template fills in; null when unknown. */
  readonly match: string | null;
  /** The call's `label` option, as written: what a person reads the state as. */
  readonly label?: string;
  readonly line: number;
  /** For `invoke`, the workflow it starts, when the file says which. */
  readonly child?: string;
}

export interface WorkflowMachineBranch {
  readonly type: "branch";
  readonly line: number;
  /** In the order they are tried. A null condition is the way taken when no other is. */
  readonly arms: ReadonlyArray<{
    /** As written. */
    readonly condition: string | null;
    /** From a `// @label …` comment before it: what a person reads the way as. */
    readonly label?: string;
    readonly body: ReadonlyArray<WorkflowMachineNode>;
  }>;
}

export interface WorkflowMachineLoop {
  readonly type: "loop";
  readonly line: number;
  /** What keeps it going, as written. */
  readonly condition: string;
  /** From a `// @label …` comment before it. */
  readonly label?: string;
  readonly body: ReadonlyArray<WorkflowMachineNode>;
}

export interface WorkflowMachineParallel {
  readonly type: "parallel";
  readonly line: number;
  /** One arm run once per item of a list rather than arms side by side. */
  readonly each: boolean;
  readonly arms: ReadonlyArray<ReadonlyArray<WorkflowMachineNode>>;
}

export interface WorkflowMachineEnd {
  readonly type: "end";
  readonly line: number;
  readonly outcome: WorkflowMachineEndOutcome;
  /** The reason a stop or skip gives, as written. */
  readonly detail?: string;
}

export type WorkflowMachineNode =
  | WorkflowMachineState
  | WorkflowMachineBranch
  | WorkflowMachineLoop
  | WorkflowMachineParallel
  | WorkflowMachineEnd;

const Body = Schema.Array(
  Schema.suspend((): Schema.Codec<WorkflowMachineNode> => WorkflowMachineNode),
);

export const WorkflowMachineNode: Schema.Codec<WorkflowMachineNode> = Schema.Union([
  Schema.Struct({
    type: Schema.Literal("state"),
    kind: WorkflowMachineStateKind,
    name: Schema.String,
    match: Schema.NullOr(Schema.String),
    label: Schema.optionalKey(Schema.String),
    line: Schema.Number,
    child: Schema.optionalKey(Schema.String),
  }),
  Schema.Struct({
    type: Schema.Literal("branch"),
    line: Schema.Number,
    arms: Schema.Array(
      Schema.Struct({
        condition: Schema.NullOr(Schema.String),
        label: Schema.optionalKey(Schema.String),
        body: Body,
      }),
    ),
  }),
  Schema.Struct({
    type: Schema.Literal("loop"),
    line: Schema.Number,
    condition: Schema.String,
    label: Schema.optionalKey(Schema.String),
    body: Body,
  }),
  Schema.Struct({
    type: Schema.Literal("parallel"),
    line: Schema.Number,
    each: Schema.Boolean,
    arms: Schema.Array(Body),
  }),
  Schema.Struct({
    type: Schema.Literal("end"),
    line: Schema.Number,
    outcome: WorkflowMachineEndOutcome,
    detail: Schema.optionalKey(Schema.String),
  }),
]);

/** One workflow of a definitions file, drawn as the states it can go through. */
export const WorkflowMachine = Schema.Struct({
  /** As registered, with its folder's prefix. */
  workflow: Schema.String,
  /** Null when the file works it out in code. */
  version: Schema.NullOr(Schema.Number),
  line: Schema.Number,
  body: Body,
});
export type WorkflowMachine = typeof WorkflowMachine.Type;
