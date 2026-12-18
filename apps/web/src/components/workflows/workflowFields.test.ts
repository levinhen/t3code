import { describe, expect, it } from "vite-plus/test";

import {
  readDefinitionForm,
  setOption,
  setTriggers,
  type FormWorkflow,
  type OptionsObject,
} from "./workflowFields";
import { workflowTemplate } from "./workflowTemplate";

// Shaped like a real project file: shared consts, helpers, computed briefs, a conditional.
const PROJECT_FILE = `const { workflow, agent, ask, title } = T3;

const PROJECT = "/home/me/app";
const REVIEWER = {
  instanceId: "codex",
  model: "gpt-5",
  options: [{ id: "reasoningEffort", value: "high" }],
};
const brief = (task: string) => \`\${task}\\n\\nRules apply.\`;

export const watch = workflow(
  "watch",
  {
    version: 2,
    payload: T3.Tick,
    triggers: [T3.every("1 hour"), T3.daily("09:30", { weekdays: [1, 2, 3, 4, 5] }), custom()],
    concurrency: 1,
  },
  Effect.fn(function* () {
    yield* agent("look", { project: PROJECT, brief: "Look around.", timeout: "30 minutes" });
  }),
);

workflow(
  "fix",
  {
    version: 1,
    payload: Schema.Struct({ task: Schema.String }),
  },
  Effect.fn(function* (payload) {
    yield* title(payload.task);
    const built = yield* agent("implement", {
      project: PROJECT,
      title: \`Build: \${payload.task}\`,
      brief: brief(payload.task),
      timeout: "3 hours",
    });
    yield* agent.try("review", {
      project: PROJECT,
      model: REVIEWER,
      brief: "Review it.",
    });
    for (let round = 1; round <= 2; round++) {
      yield* agent(
        \`retry-\${round}\`,
        round === 1 ? { thread: built.thread, brief: "Again." } : { project: PROJECT, brief: "Again." },
      );
    }
  }),
);
`;

function read(source: string) {
  const form = readDefinitionForm(source);
  if (!form.ok) throw new Error(form.message);
  return form.workflows;
}

const workflowIn = (source: string, name: string): FormWorkflow => {
  const found = read(source).find((candidate) => candidate.name === name);
  if (found === undefined) throw new Error(`no workflow ${name}`);
  return found;
};

function optionsOf(source: string, name: string): OptionsObject {
  const options = workflowIn(source, name).options;
  if (options === null) throw new Error(`no options for ${name}`);
  return options;
}

function stepOf(source: string, workflow: string, step: string): OptionsObject {
  const options = workflowIn(source, workflow).agents.find(
    (candidate) => candidate.name === step,
  )?.options;
  if (!options) throw new Error(`no options for ${workflow}/${step}`);
  return options;
}

/** Everything but one changed region is the same, byte for byte. */
function changedRegion(before: string, after: string) {
  let start = 0;
  while (start < before.length && before[start] === after[start]) start += 1;
  let end = 0;
  while (
    end < before.length - start &&
    before[before.length - 1 - end] === after[after.length - 1 - end]
  ) {
    end += 1;
  }
  return {
    removed: before.slice(start, before.length - end),
    added: after.slice(start, after.length - end),
  };
}

describe("readDefinitionForm", () => {
  it("reads the template a new file starts as", () => {
    const [workflow, ...others] = read(workflowTemplate("release.ts"));
    expect(others).toEqual([]);
    expect(workflow).toMatchObject({ name: "release", payload: "other", triggers: null });
    expect(workflow?.options?.fields.version?.written).toMatchObject({ kind: "literal", value: 1 });
    expect(workflow?.agents.map((agent) => agent.name)).toEqual(["work", "undo"]);
    expect(workflow?.agents[0]?.options?.fields.project?.written).toMatchObject({
      kind: "literal",
      value: "/path/to/project",
    });
    expect(workflow?.agents[0]?.options?.fields.brief?.written).toMatchObject({
      kind: "code",
      text: "payload.task",
    });
  });

  it("tells values, shared consts and code apart", () => {
    const fix = workflowIn(PROJECT_FILE, "fix");
    expect(fix.payload).toBe("other");
    expect(fix.agents.map((agent) => agent.name)).toEqual([
      "implement",
      "review",
      "`retry-${round}`",
    ]);
    const implement = fix.agents[0]!.options!.fields;
    expect(implement.project?.written).toMatchObject({
      kind: "shared",
      name: "PROJECT",
      value: "/home/me/app",
      uses: 4,
    });
    expect(implement.title?.written).toMatchObject({
      kind: "code",
      text: "`Build: ${payload.task}`",
    });
    expect(implement.brief?.written).toMatchObject({ kind: "code", text: "brief(payload.task)" });
    expect(implement.timeout?.written).toMatchObject({ kind: "literal", value: "3 hours" });
    expect(fix.agents[1]!.options!.fields.model?.written).toMatchObject({
      kind: "shared",
      name: "REVIEWER",
      uses: 1,
      value: {
        instanceId: "codex",
        model: "gpt-5",
        options: [{ id: "reasoningEffort", value: "high" }],
      },
    });
    // A conditional is the file's to decide.
    expect(fix.agents[2]!.options).toBeNull();
  });

  it("reads the triggers it can show and keeps the rest as code", () => {
    const watch = workflowIn(PROJECT_FILE, "watch");
    expect(watch.payload).toBe("tick");
    expect(watch.triggers).toEqual([
      { kind: "every", interval: "1 hour", source: 'T3.every("1 hour")' },
      {
        kind: "daily",
        time: "09:30",
        weekdays: [1, 2, 3, 4, 5],
        source: 'T3.daily("09:30", { weekdays: [1, 2, 3, 4, 5] })',
      },
      { kind: "code", source: "custom()" },
    ]);
  });

  it("reads destructured trigger helpers and a webhook payload", () => {
    const [hook] = read(`const { workflow, webhook } = T3;
workflow("hook", { version: 1, payload: T3.WebhookRequest, triggers: [webhook("github")] }, Effect.fn(function* () {}));`);
    expect(hook).toMatchObject({
      payload: "webhook",
      triggers: [{ kind: "webhook", name: "github" }],
    });
  });

  it("says where a file does not parse", () => {
    expect(readDefinitionForm("workflow(\n  'x',\n  {")).toMatchObject({ ok: false, line: 3 });
  });

  it("does not take a const shadowed elsewhere for the shared one", () => {
    const source = `const PROJECT = "/a";
workflow("w", { version: 1, payload: T3.Tick }, Effect.fn(function* () {
  const PROJECT = "/b";
  yield* agent("s", { project: PROJECT, brief: "x" });
}));`;
    expect(stepOf(source, "w", "s").fields.project?.written).toMatchObject({ kind: "code" });
  });
});

describe("setOption", () => {
  it("changes only the value it writes", () => {
    const after = setOption(
      PROJECT_FILE,
      stepOf(PROJECT_FILE, "fix", "implement"),
      "timeout",
      "2 hours",
    );
    expect(changedRegion(PROJECT_FILE, after)).toEqual({ removed: "3", added: "2" });
    expect(stepOf(after, "fix", "implement").fields.timeout?.written).toMatchObject({
      value: "2 hours",
    });
  });

  it("changes a shared const where it is declared, or only this use when asked", () => {
    const review = stepOf(PROJECT_FILE, "fix", "review");
    const model = { instanceId: "claude", model: "opus" };
    const everywhere = setOption(PROJECT_FILE, review, "model", model);
    expect(everywhere).toContain('const REVIEWER = { instanceId: "claude", model: "opus" };');
    expect(everywhere).toContain("model: REVIEWER,");

    const here = setOption(PROJECT_FILE, review, "model", model, { here: true });
    expect(here).toContain('model: { instanceId: "claude", model: "opus" },');
    expect(here).toContain('const REVIEWER = {\n  instanceId: "codex",');
  });

  it("adds a field after the last one, in the object's own layout", () => {
    const multiline = setOption(
      PROJECT_FILE,
      stepOf(PROJECT_FILE, "fix", "review"),
      "runtimeMode",
      "full-access",
    );
    expect(multiline).toContain(
      '      model: REVIEWER,\n      brief: "Review it.",\n      runtimeMode: "full-access",\n    });',
    );
    const inline = setOption(
      PROJECT_FILE,
      stepOf(PROJECT_FILE, "watch", "look"),
      "quiet",
      "5 minutes",
    );
    expect(inline).toContain('timeout: "30 minutes", quiet: "5 minutes" });');
    const empty = `workflow("w", { version: 1, payload: T3.Tick }, Effect.fn(function* () {
  yield* agent("s", {});
}));`;
    expect(setOption(empty, stepOf(empty, "w", "s"), "brief", "Go.")).toContain(
      'agent("s", { brief: "Go." })',
    );
  });

  it("takes a field out with its line, or with its comma on a shared line", () => {
    const own = setOption(PROJECT_FILE, optionsOf(PROJECT_FILE, "watch"), "concurrency", undefined);
    expect(own).toBe(PROJECT_FILE.replace("    concurrency: 1,\n", ""));

    const look = stepOf(PROJECT_FILE, "watch", "look");
    expect(setOption(PROJECT_FILE, look, "timeout", undefined)).toContain(
      'agent("look", { project: PROJECT, brief: "Look around." });',
    );
    expect(setOption(PROJECT_FILE, look, "project", undefined)).toContain(
      'agent("look", { brief: "Look around.", timeout: "30 minutes" });',
    );
  });

  it("writes a shorthand field out in full", () => {
    const source = `workflow("w", { version: 1, payload: T3.Tick }, Effect.fn(function* () {
  const project = "/a";
  yield* agent("s", { project, brief: "x" });
}));`;
    expect(setOption(source, stepOf(source, "w", "s"), "project", "/b", { here: true })).toContain(
      'agent("s", { project: "/b", brief: "x" })',
    );
  });

  it("writes a brief with line breaks as a template literal that reads back the same", () => {
    const brief = "Line one with `ticks` and ${braces}\nLine two \\ done";
    const after = setOption(PROJECT_FILE, stepOf(PROJECT_FILE, "fix", "review"), "brief", brief);
    expect(after).toContain(
      "brief: `Line one with \\`ticks\\` and \\${braces}\nLine two \\\\ done`,",
    );
    expect(stepOf(after, "fix", "review").fields.brief?.written).toMatchObject({
      kind: "literal",
      value: brief,
    });
  });
});

describe("setTriggers", () => {
  it("keeps the triggers it did not change as they were written", () => {
    const watch = workflowIn(PROJECT_FILE, "watch");
    const triggers = watch.triggers === "code" || watch.triggers === null ? [] : watch.triggers;
    const after = setTriggers(PROJECT_FILE, watch.options!, [
      { kind: "every", interval: "2 hours" },
      ...triggers.slice(1),
    ]);
    expect(after).toContain(
      'triggers: [T3.every("2 hours"), T3.daily("09:30", { weekdays: [1, 2, 3, 4, 5] }), custom()],',
    );
  });

  it("adds the first trigger and takes the list out with the last", () => {
    const source = `workflow("w", {
  version: 1,
  payload: T3.Tick,
}, Effect.fn(function* () {}));`;
    const added = setTriggers(source, optionsOf(source, "w"), [
      { kind: "daily", time: "08:00", weekdays: null },
    ]);
    expect(added).toContain('  payload: T3.Tick,\n  triggers: [T3.daily("08:00")],\n}');
    expect(setTriggers(added, optionsOf(added, "w"), [])).toBe(source);
  });
});
