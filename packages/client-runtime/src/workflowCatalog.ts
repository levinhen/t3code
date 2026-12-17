import type {
  WorkflowQuestion,
  WorkflowRun,
  WorkflowRunsSnapshot,
  WorkflowSummary,
} from "@t3tools/contracts";
import { workflowScopeOf } from "@t3tools/shared/workflowScope";

export interface WorkflowCatalogEntry {
  readonly summary: WorkflowSummary;
  /** Open questions of its runs, and its paused runs. */
  readonly needsYou: number;
  /** Its runs that have not ended. */
  readonly active: number;
  readonly runs: number;
  /** Its newest run, skipped ones included: a schedule that skips still says it fired. */
  readonly lastRun: WorkflowRun | null;
}

const ENDED = new Set<WorkflowRun["status"]>(["completed", "stopped", "skipped", "cancelled"]);

/** Every registered workflow, in the server's order, with what its runs are doing. */
export function workflowCatalog(
  snapshot: Pick<WorkflowRunsSnapshot, "workflows" | "runs" | "questions">,
): ReadonlyArray<WorkflowCatalogEntry> {
  const runsOf = new Map<string, Array<WorkflowRun>>();
  for (const run of snapshot.runs) {
    const list = runsOf.get(run.workflow);
    if (list === undefined) runsOf.set(run.workflow, [run]);
    else list.push(run);
  }
  const workflowOfRun = new Map(snapshot.runs.map((run) => [run.runId, run.workflow]));
  const asking = new Map<string, number>();
  for (const question of snapshot.questions as ReadonlyArray<WorkflowQuestion>) {
    const workflow = workflowOfRun.get(question.runId);
    if (workflow !== undefined) asking.set(workflow, (asking.get(workflow) ?? 0) + 1);
  }
  return snapshot.workflows.map((summary) => {
    const runs = runsOf.get(summary.name) ?? [];
    // Counted as the server counts the sidebar's badge.
    const paused = runs.filter((run) => run.status === "paused").length;
    const lastRun = runs.reduce<WorkflowRun | null>(
      (newest, run) => (newest === null || run.startedAt > newest.startedAt ? run : newest),
      null,
    );
    return {
      summary,
      needsYou: (asking.get(summary.name) ?? 0) + paused,
      active: runs.filter((run) => !ENDED.has(run.status)).length,
      runs: runs.length,
      lastRun,
    };
  });
}

export interface WorkflowCatalogGroup {
  /** The project folder the workflows are defined in, or null for the server's own. */
  readonly scope: string | null;
  readonly entries: ReadonlyArray<WorkflowCatalogEntry>;
}

/** The catalog by project folder, in the order the folders first appear, each keeping its order. */
export function groupWorkflowCatalog(
  entries: ReadonlyArray<WorkflowCatalogEntry>,
): ReadonlyArray<WorkflowCatalogGroup> {
  const groups = new Map<string | null, Array<WorkflowCatalogEntry>>();
  for (const entry of entries) {
    const scope = workflowScopeOf(entry.summary.name) ?? null;
    const group = groups.get(scope);
    if (group === undefined) groups.set(scope, [entry]);
    else group.push(entry);
  }
  return [...groups].map(([scope, grouped]) => ({ scope, entries: grouped }));
}

export type WorkflowTrigger =
  | { readonly kind: "every"; readonly interval: string }
  | { readonly kind: "daily"; readonly time: string; readonly weekdays: ReadonlyArray<number> }
  | { readonly kind: "webhook"; readonly name: string }
  | { readonly kind: "issues" | "pull-requests"; readonly project: string }
  | { readonly kind: "other"; readonly text: string };

const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

/** A trigger as the server words it in a `WorkflowSummary`, taken apart to be worded again. */
export function parseWorkflowTrigger(text: string): WorkflowTrigger {
  const every = /^every (.+)$/.exec(text);
  if (every?.[1] !== undefined) return { kind: "every", interval: every[1] };
  const daily = /^daily at (\d{2}:\d{2})(?: on (.+))?$/.exec(text);
  if (daily?.[1] !== undefined) {
    const weekdays = (daily[2] ?? "").split(", ").flatMap((day) => {
      const index = WEEKDAYS.indexOf(day);
      return index === -1 ? [] : [index];
    });
    return { kind: "daily", time: daily[1], weekdays };
  }
  const webhook = /^webhook (.+)$/.exec(text);
  if (webhook?.[1] !== undefined) return { kind: "webhook", name: webhook[1] };
  const opened = /^new (issues|pull requests) in (.+)$/.exec(text);
  if (opened?.[2] !== undefined) {
    return { kind: opened[1] === "issues" ? "issues" : "pull-requests", project: opened[2] };
  }
  return { kind: "other", text };
}

export type WorkflowPayloadField =
  | {
      readonly name: string;
      readonly required: boolean;
      readonly description: string | null;
      readonly kind: "string" | "number" | "integer" | "boolean" | "json";
    }
  | {
      readonly name: string;
      readonly required: boolean;
      readonly description: string | null;
      readonly kind: "choice";
      readonly options: ReadonlyArray<string>;
    };

type JsonObject = { readonly [key: string]: unknown };

const isObject = (value: unknown): value is JsonObject =>
  typeof value === "object" && value !== null && !Array.isArray(value);

function resolveRef(schema: unknown, root: JsonObject): unknown {
  if (!isObject(schema) || typeof schema.$ref !== "string") return schema;
  const name = /^#\/\$defs\/(.+)$/.exec(schema.$ref)?.[1];
  const defs = root.$defs;
  return name !== undefined && isObject(defs) ? resolveRef(defs[name], root) : schema;
}

/** `anyOf` with `null` is how an optional key reads; the field is the other half. */
function withoutNull(schema: unknown, root: JsonObject): unknown {
  const resolved = resolveRef(schema, root);
  if (!isObject(resolved) || !Array.isArray(resolved.anyOf)) return resolved;
  const rest = resolved.anyOf.filter(
    (member) => !(isObject(member) && member.type === "null" && Object.keys(member).length === 1),
  );
  return rest.length === 1 ? withoutNull(rest[0], root) : { ...resolved, anyOf: rest };
}

function choicesOf(schema: JsonObject, root: JsonObject): ReadonlyArray<string> | null {
  if (Array.isArray(schema.enum) && schema.enum.every((value) => typeof value === "string")) {
    return schema.enum as ReadonlyArray<string>;
  }
  if (!Array.isArray(schema.anyOf)) return null;
  const constants = schema.anyOf.map((member) => {
    const resolved = resolveRef(member, root);
    if (!isObject(resolved)) return null;
    if (typeof resolved.const === "string") return resolved.const;
    return Array.isArray(resolved.enum) &&
      resolved.enum.length === 1 &&
      typeof resolved.enum[0] === "string"
      ? resolved.enum[0]
      : null;
  });
  return constants.every((value) => value !== null) ? (constants as ReadonlyArray<string>) : null;
}

/**
 * The fields of a form for a payload's JSON Schema, one per property of an object. Null when the
 * payload is not an object of named properties, which only raw JSON can give.
 */
export function workflowPayloadFields(schema: unknown): ReadonlyArray<WorkflowPayloadField> | null {
  if (!isObject(schema)) return null;
  const root = resolveRef(schema, schema);
  if (!isObject(root) || root.type !== "object" || !isObject(root.properties ?? {})) return null;
  const properties = (root.properties ?? {}) as JsonObject;
  const required = new Set(
    Array.isArray(root.required) ? root.required.filter((name) => typeof name === "string") : [],
  );
  return Object.entries(properties).map(([name, raw]) => {
    const property = withoutNull(raw, schema);
    const base = {
      name,
      required: required.has(name),
      description:
        isObject(property) && typeof property.description === "string"
          ? property.description
          : null,
    };
    if (!isObject(property)) return { ...base, kind: "json" as const };
    const options = choicesOf(property, schema);
    if (options !== null && options.length > 0)
      return { ...base, kind: "choice" as const, options };
    switch (property.type) {
      case "string":
      case "number":
      case "integer":
      case "boolean":
        return { ...base, kind: property.type };
      default:
        return { ...base, kind: "json" as const };
    }
  });
}

export type WorkflowPayloadValues = Readonly<Record<string, string | boolean>>;

/** What a form starts with: blanks, except what a schedule's tick or a single choice settles. */
export function workflowPayloadInitialValues(
  fields: ReadonlyArray<WorkflowPayloadField>,
  nowIso: string,
): WorkflowPayloadValues {
  return Object.fromEntries(
    fields.map((field) => {
      if (field.kind === "boolean") return [field.name, false];
      if (field.kind === "choice" && field.required) return [field.name, field.options[0] ?? ""];
      // A schedule's `Tick`: running it by hand is a tick at this moment.
      if (field.kind === "string" && field.name === "scheduledAt") {
        return [field.name, nowIso];
      }
      return [field.name, ""];
    }),
  );
}

export type WorkflowPayloadResult =
  | { readonly ok: true; readonly value: unknown }
  | {
      readonly ok: false;
      readonly field: string;
      readonly problem: "required" | "number" | "json";
    };

/** The payload the form's values make, or the first field that cannot be read. */
export function workflowPayloadFromValues(
  fields: ReadonlyArray<WorkflowPayloadField>,
  values: WorkflowPayloadValues,
): WorkflowPayloadResult {
  const payload: Record<string, unknown> = {};
  for (const field of fields) {
    const value = values[field.name];
    if (field.kind === "boolean") {
      payload[field.name] = value === true;
      continue;
    }
    const text = typeof value === "string" ? value : "";
    if (text.trim() === "") {
      if (field.required && field.kind !== "string") {
        return { ok: false, field: field.name, problem: "required" };
      }
      if (field.required) payload[field.name] = text;
      continue;
    }
    if (field.kind === "number" || field.kind === "integer") {
      const number = Number(text);
      if (!Number.isFinite(number) || (field.kind === "integer" && !Number.isInteger(number))) {
        return { ok: false, field: field.name, problem: "number" };
      }
      payload[field.name] = number;
    } else if (field.kind === "json") {
      try {
        payload[field.name] = JSON.parse(text) as unknown;
      } catch {
        return { ok: false, field: field.name, problem: "json" };
      }
    } else {
      payload[field.name] = text;
    }
  }
  return { ok: true, value: payload };
}
