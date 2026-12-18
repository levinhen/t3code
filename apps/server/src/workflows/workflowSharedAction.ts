// oxlint-disable effecttsgo/node-builtin-import -- hashes the approved request with node:crypto.
// A write through the host's shared-tool bridge, from a workflow without an agent in between.
// Every call asks a person in the app first, with the request bound to the answer, and sends at
// most once: a write whose end T3 did not see is reported, never sent again.
import * as NodeCrypto from "node:crypto";
import type * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import { checkOptions } from "./options.ts";
import { claim, type InRun, journaled, RunContext, step, text } from "./workflow.ts";
import { ask } from "./workflowAgent.ts";
import { WorkflowSharedTools } from "./WorkflowSharedTools.ts";

export interface SharedActionOptions {
  /** What the workflow's picture shows the step as; the run does not read it. */
  readonly label?: string;
  /** An action operation the host's catalog lists for the project, such as `remote.action`. */
  readonly operation: string;
  readonly arguments: Readonly<Record<string, Schema.Json>>;
  /** Why, in words the approver reads. */
  readonly reason: string;
  /** The project's id or folder. The project of the workflow's folder by default. */
  readonly project?: string;
  /** How long the approval waits for a person. Past it nothing is sent. */
  readonly timeout?: Duration.Input;
}

const Output = {
  output: Schema.String,
  exitCode: Schema.Number,
  truncated: Schema.Boolean,
};

/**
 * How a shared action ended. `done` and `failed` are the bridge's own answer, sent once.
 * `unconfirmed` is a write that may have reached its target: check there before trying again.
 * `not_approved` and `refused` sent nothing.
 */
export const SharedActionResult = Schema.Union([
  Schema.Struct({ outcome: Schema.Literal("done"), ...Output }),
  Schema.Struct({ outcome: Schema.Literal("failed"), ...Output }),
  Schema.Struct({ outcome: Schema.Literal("unconfirmed"), detail: Schema.String }),
  Schema.Struct({
    outcome: Schema.Literal("not_approved"),
    detail: Schema.String,
    answeredBy: Schema.optional(Schema.String),
  }),
  Schema.Struct({ outcome: Schema.Literal("refused"), detail: Schema.String }),
]);
export type SharedActionResult = typeof SharedActionResult.Type;

const Prepared = Schema.Union([
  Schema.Struct({
    ready: Schema.Literal(true),
    root: Schema.String,
    fingerprint: Schema.String,
    prompt: Schema.String,
  }),
  Schema.Struct({ ready: Schema.Literal(false), detail: Schema.String }),
]);

const OPTIONS = ["label", "operation", "arguments", "reason", "project", "timeout"];
const PROMPT_LIMIT = 12_000;
const APPROVE = "Approve";
const REJECT = "Reject";

const canonical = (value: unknown): unknown =>
  Array.isArray(value)
    ? value.map(canonical)
    : typeof value === "object" && value !== null
      ? Object.fromEntries(
          Object.keys(value)
            .toSorted()
            .map((key) => [key, canonical((value as Record<string, unknown>)[key])]),
        )
      : value;

/** Names the exact request an approval is for: what, with which arguments, why, and where. */
export const fingerprintOf = (request: {
  readonly operation: string;
  readonly arguments: unknown;
  readonly reason: string;
  readonly root: string;
}) =>
  NodeCrypto.createHash("sha256")
    .update(JSON.stringify(canonical(request)))
    .digest("hex");

const SECRET_KEY =
  /pass(word|wd)?|secret|token|cookie|credential|authori[sz]ation|api[-_]?key|private[-_]?key/i;
const SECRET_TEXT = /\b(Bearer|Basic)\s+[\w.~+/=-]{8,}/gi;

/** The arguments as the approval shows them, with what looks like a credential hidden. */
export const redactedForApproval = (value: unknown): unknown => {
  if (typeof value === "string") return value.replace(SECRET_TEXT, "$1 <redacted>");
  if (Array.isArray(value)) return value.map(redactedForApproval);
  if (typeof value === "object" && value !== null) {
    return Object.fromEntries(
      Object.entries(value).map(([key, field]) => [
        key,
        SECRET_KEY.test(key) ? "<redacted>" : redactedForApproval(field),
      ]),
    );
  }
  return value;
};

const localPrompt = (request: {
  readonly operation: string;
  readonly arguments: unknown;
  readonly reason: string;
  readonly root: string;
}) =>
  [
    "Run this local shared-tool write once?",
    `Project: ${request.root}`,
    `Operation: ${request.operation}`,
    `Reason: ${request.reason}`,
    `Arguments: ${JSON.stringify(redactedForApproval(request.arguments), null, 2)}`,
  ].join("\n");

const checked = (name: string, options: SharedActionOptions) => {
  checkOptions(`sharedAction("${name}")`, options, OPTIONS);
  const { operation, arguments: args, reason, project } = options;
  if (typeof operation !== "string" || operation.trim() === "") {
    throw new Error(`sharedAction("${name}") needs an \`operation\`.`);
  }
  if (typeof args !== "object" || args === null || Array.isArray(args)) {
    throw new Error(`sharedAction("${name}")'s \`arguments\` are an object.`);
  }
  if (typeof reason !== "string" || reason.trim().length < 4) {
    throw new Error(`sharedAction("${name}") needs a \`reason\` that says why.`);
  }
  if (project !== undefined && typeof project !== "string") {
    throw new Error(`sharedAction("${name}")'s \`project\` is a project id or folder.`);
  }
};

/**
 * Run a host-managed write (`t3_shared_action`'s operations) as steps named after `name`: one that
 * checks the project and builds what the approver sees, the question `name` itself, and one that
 * sends. Only an approval given in the T3 app, to these exact arguments, lets the write through.
 */
export const sharedAction = Effect.fn("workflow.sharedAction")(function* (
  name: string,
  options: SharedActionOptions,
): Effect.fn.Return<SharedActionResult, never, InRun> {
  checked(name, options);
  const { operation, reason } = options;
  const args = options.arguments;
  const shared = Option.getOrUndefined(yield* Effect.serviceOption(WorkflowSharedTools));
  const { workflow } = yield* RunContext;
  const request = { operation, arguments: args, reason };

  const prepared = yield* step(
    `${name}:prepare`,
    { returns: Prepared, ...(options.label === undefined ? {} : { label: options.label }) },
    Effect.gen(function* () {
      if (shared === undefined) {
        return { ready: false as const, detail: "This server has no shared-tool bridge." };
      }
      const root = yield* shared.projectRoot({ workflow, project: options.project });
      const fingerprint = fingerprintOf({ ...request, root });
      if (operation === "remote.action") {
        // The bridge's own preview, as the thread approval card shows it, sends nothing.
        const preview = yield* shared.call({ mode: "preview", root, input: request });
        if (preview.exitCode !== 0) {
          return { ready: false as const, detail: preview.output };
        }
        return { ready: true as const, root, fingerprint, prompt: preview.output };
      }
      const prompt = localPrompt({ ...request, root });
      if (prompt.length > PROMPT_LIMIT) {
        return {
          ready: false as const,
          detail: "The arguments are too large to show in full for approval. Split the write.",
        };
      }
      return { ready: true as const, root, fingerprint, prompt };
    }).pipe(
      Effect.catch((error) => Effect.succeed({ ready: false as const, detail: text(error) })),
    ),
  );
  if (!prepared.ready) return { outcome: "refused" as const, detail: prepared.detail };

  const answer = yield* ask(name, {
    title: `Approve ${operation}`,
    choices: [
      { value: APPROVE, description: "Send this write once, with exactly these arguments." },
      { value: REJECT, description: "Send nothing." },
    ],
    data: {
      body: prepared.prompt,
      operation,
      project: prepared.root,
      fingerprint: prepared.fingerprint,
    },
    ...(options.timeout === undefined ? {} : { timeout: options.timeout }),
  });
  if (Option.isNone(answer)) {
    return {
      outcome: "not_approved" as const,
      detail: "The approval timed out or was withdrawn. Nothing was sent.",
    };
  }
  const { choice, answeredBy, answeredBySession } = answer.value;
  const by = answeredBy === undefined ? {} : { answeredBy };
  if (choice !== APPROVE) {
    const why = answer.value.reason === undefined ? "" : ` (${answer.value.reason})`;
    return {
      outcome: "not_approved" as const,
      detail: `The write was rejected${why}. Nothing was sent.`,
      ...by,
    };
  }
  // An agent or the CLI can answer questions too; only a person's client session authorizes.
  if (answeredBySession === undefined) {
    return {
      outcome: "not_approved" as const,
      detail:
        "Only an approval given in the T3 app authorizes a write, not one sent by an agent or the CLI. Nothing was sent.",
      ...by,
    };
  }

  const sendName = `${name}:send`;
  const run = yield* claim(sendName);
  const send = Effect.gen(function* () {
    // Counted before anything goes out: a second start means the first may have sent it.
    const attempts = yield* run.store.stepStarted(run.runId, sendName, "step");
    if (attempts > 1) {
      return {
        outcome: "unconfirmed" as const,
        detail:
          "An earlier try of this write was cut off, so it may have reached its target. It was not sent again. Check the target before trying again.",
      };
    }
    if (shared === undefined) {
      return { outcome: "refused" as const, detail: "This server has no shared-tool bridge." };
    }
    const root = yield* shared.projectRoot({ workflow, project: options.project }).pipe(
      Effect.map((value) => ({ value })),
      Effect.catch((error) => Effect.succeed({ refused: error.reason })),
    );
    if ("refused" in root) return { outcome: "refused" as const, detail: root.refused };
    if (fingerprintOf({ ...request, root: root.value }) !== prepared.fingerprint) {
      return {
        outcome: "refused" as const,
        detail:
          "The write is not the one that was approved: its arguments, reason or project changed. Nothing was sent.",
      };
    }
    return yield* shared.call({ mode: "action", root: root.value, input: request }).pipe(
      Effect.map((result) => ({
        outcome: result.exitCode === 0 ? ("done" as const) : ("failed" as const),
        ...result,
      })),
      Effect.catch((error) =>
        Effect.succeed({
          outcome: "unconfirmed" as const,
          detail: `${error.reason} The write may have reached its target and was not sent again. Check the target before trying again.`,
        }),
      ),
    );
  }).pipe(
    Effect.tap((result) =>
      Effect.andThen(
        run.store.stepEnded(run.runId, sendName, "completed", null),
        Effect.ignore(run.store.stepResult(run.runId, sendName, result as Schema.Json)),
      ),
    ),
  );
  return yield* Effect.orDie(
    journaled(run, sendName, `step/${sendName}`, SharedActionResult, send),
  );
});
