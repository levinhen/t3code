import { describe, expect, it } from "vite-plus/test";

import { workflowMachines } from "./WorkflowMachines.ts";

const HEADER = `const { workflow, step, agent, ask, invoke, sleep, title, stop } = T3;`;
const machine = (body: string, file = "flows.ts") => workflowMachines(file, `${HEADER}${body}`);

describe("workflowMachines", () => {
  it("reads states, ways out and the end from a workflow's body", () => {
    const [read] = machine(`
const HOLD = "Hold";
export default workflow("release", { version: 2, payload: Schema.Struct({}) },
  Effect.fn(function* (payload) {
    yield* title("Release");
    const notes = yield* step("notes", { returns: Schema.String }, Effect.succeed("x"));
    const go = yield* ask("ship", { title: notes, choices: ["Ship", HOLD] });
    if (Option.isNone(go) || go.value.choice === HOLD) return yield* stop("held back");
    yield* agent.try("announce", { brief: "post it" });
    return { shipped: true };
  }),
);`);
    expect(read).toEqual({
      workflow: "release",
      version: 2,
      line: 3,
      body: [
        { type: "state", kind: "step", name: "notes", match: "notes", line: 6 },
        { type: "state", kind: "ask", name: "ship", match: "ship", line: 7 },
        {
          type: "branch",
          line: 8,
          arms: [
            {
              condition: 'Option.isNone(go) || go.value.choice === "Hold"',
              body: [{ type: "end", line: 8, outcome: "stop", detail: "held back" }],
            },
            { condition: null, body: [] },
          ],
        },
        { type: "state", kind: "agent", name: "announce", match: "announce", line: 9 },
        { type: "end", line: 10, outcome: "done" },
      ],
    });
  });

  it("draws a shared action as the question it asks", () => {
    const [read] = machine(`
export default workflow("open", { version: 1, payload: Schema.Struct({}) }, Effect.fn(function* () {
  return yield* T3.sharedAction("open-mr", { label: "Open the MR", operation: "remote.action", arguments: {}, reason: "why" });
}));`);
    expect(read?.body[0]).toEqual({
      type: "state",
      kind: "ask",
      name: "open-mr",
      match: "open-mr",
      label: "Open the MR",
      line: 3,
    });
  });

  it("draws a polling loop as one loop, its templated names matching every round", () => {
    const [read] = machine(`
const POLLS = 72;
const watch = workflow("watch", { version: 1, payload: Schema.Struct({}) }, Effect.fn(function* () {
  for (let i = 1; i <= POLLS; i++) {
    const now = yield* step(\`poll-\${i}\`, { returns: Schema.String }, Effect.succeed("x"));
    if (now === "done") return now;
    if (now === "skip") continue;
    if (now === "late") break;
    yield* sleep(\`wait-\${i}\`, "10 minutes");
  }
  return yield* stop("gave up");
}));`);
    const [loop, end] = read!.body;
    expect(loop).toMatchObject({ type: "loop", condition: "i <= 72" });
    expect(loop?.type === "loop" ? loop.body : []).toMatchObject([
      { type: "state", name: "poll-{i}", match: "poll-*" },
      { type: "branch", arms: [{ body: [{ type: "end", outcome: "done" }] }, { body: [] }] },
      { type: "branch", arms: [{ body: [{ type: "end", outcome: "continue" }] }, { body: [] }] },
      { type: "branch", arms: [{ body: [{ type: "end", outcome: "break" }] }, { body: [] }] },
      { type: "state", kind: "sleep", name: "wait-{i}", match: "wait-*" },
    ]);
    expect(end).toMatchObject({ type: "end", outcome: "stop", detail: "gave up" });
  });

  it("reads each state's label from its options, wherever its call takes them", () => {
    const [read] = machine(`
const CHECK = "查询状态";
workflow("labelled", { version: 1, payload: Schema.Struct({}) }, Effect.fn(function* () {
  for (let i = 1; i <= 3; i++) {
    yield* step.try(\`poll-\${i}\`, { label: CHECK, returns: Schema.String }, Effect.succeed("x"));
    yield* sleep(\`wait-\${i}\`, "1 minute", { label: \`第 \${i} 次等待\` });
  }
  yield* agent("fix", { brief: "fix it", "label": "修复" });
  yield* ask("ship", { title: "Ship?", choices: ["Yes"], label: "  " });
  yield* invoke("child", other, {}, { key: "k", label: "盯门禁" });
  yield* step("plain", { returns: Schema.String }, Effect.succeed("x"));
}));`);
    const [loop, ...rest] = read!.body;
    expect(loop?.type === "loop" ? loop.body : []).toMatchObject([
      { name: "poll-{i}", label: "查询状态" },
      { name: "wait-{i}", label: "第 {i} 次等待" },
    ]);
    expect(rest.map((state) => (state.type === "state" ? state.label : state.type))).toEqual([
      "修复",
      undefined,
      "盯门禁",
      undefined,
    ]);
  });

  it("reads a way's or a loop's label from an @label comment before it", () => {
    const [read] = machine(`
workflow("ways", { version: 1, payload: Schema.Struct({}) }, Effect.fn(function* (payload) {
  // @label 最多查 3 轮
  for (let i = 1; i <= 3; i++) {
    const now = yield* step(\`poll-\${i}\`, { returns: Schema.String }, Effect.succeed("x"));
    // A note that is not a label.
    // @label 已合入
    if (now === "merged") return now;
    else if (/* @label 已关闭 */ now === "closed") return yield* stop("closed");
    else if (now === "gone") return yield* stop("gone");
  }
  /** @label 复核完成 */
  if (payload.review) {
    // @label 有异议
    if (payload.strict) yield* step("strict", { returns: Schema.String }, Effect.succeed("x"));
  }
  if (payload.a) {
    if (payload.b) yield* step("both", { returns: Schema.String }, Effect.succeed("x"));
  }
}));`);
    const [loop, labelled, plain] = read!.body;
    expect(loop).toMatchObject({ type: "loop", condition: "i <= 3", label: "最多查 3 轮" });
    const ways = loop?.type === "loop" ? loop.body[1] : undefined;
    expect(ways?.type === "branch" ? ways.arms : []).toMatchObject([
      { condition: 'now === "merged"', label: "已合入" },
      { condition: 'now === "closed"', label: "已关闭" },
      { condition: 'now === "gone"' },
      { condition: null },
    ]);
    expect(ways?.type === "branch" ? ways.arms[2] : undefined).not.toHaveProperty("label");
    expect(labelled).toMatchObject({
      type: "branch",
      arms: [
        { condition: "payload.review && payload.strict", label: "复核完成 · 有异议" },
        { condition: null },
      ],
    });
    expect(plain).toMatchObject({
      type: "branch",
      arms: [{ condition: "payload.a && payload.b" }, { condition: null }],
    });
    expect(plain?.type === "branch" ? plain.arms[0] : undefined).not.toHaveProperty("label");
  });

  it("names the workflow an invoke starts, behind its folder", () => {
    const machines = machine(
      `
const child = workflow("child", { version: 1, payload: Schema.Struct({}) }, Effect.fn(function* () {
  yield* step("only", { returns: Schema.String }, Effect.succeed("x"));
}));
workflow("parent", { version: 1, payload: Schema.Struct({}) }, Effect.fn(function* () {
  yield* invoke("run-child", child, {});
}));`,
      "docx/flows.ts",
    );
    expect(machines.map((read) => read.workflow)).toEqual(["docx/child", "docx/parent"]);
    expect(machines[1]?.body).toEqual([
      {
        type: "state",
        kind: "invoke",
        name: "run-child",
        match: "run-child",
        line: 6,
        child: "docx/child",
      },
    ]);
  });

  it("puts steps that run at once side by side, and leaves out code with no steps", () => {
    const [read] = machine(`
workflow("fan", { version: 1, payload: Schema.Struct({}) }, Effect.fn(function* () {
  let count = 0;
  if (count > 1) count = 2;
  for (const x of [1, 2]) count += x;
  yield* Effect.all([agent("a", {}), agent("b", {})], { concurrency: 2 });
  yield* Effect.forEach(["x"], (item) => agent(\`each-\${item}\`, {}), { concurrency: "unbounded" });
  yield* Effect.all([step("one", {}, Effect.void), step("two", {}, Effect.void)]);
}));`);
    expect(read?.body).toMatchObject([
      {
        type: "parallel",
        each: false,
        arms: [[{ name: "a" }], [{ name: "b" }]],
      },
      { type: "parallel", each: true, arms: [[{ name: "each-{item}", match: "each-*" }]] },
      { type: "state", name: "one" },
      { type: "state", name: "two" },
    ]);
  });

  it("joins an if that only holds another if into one way", () => {
    const [read] = machine(`
workflow("nested", { version: 1, payload: Schema.Struct({}) }, Effect.fn(function* () {
  const review = yield* agent("review", {});
  if (review.ok) {
    if (review.value.changes || review.value.blocking) {
      yield* agent("revise", {});
    }
  }
}));`);
    expect(read?.body[1]).toMatchObject({
      type: "branch",
      arms: [
        {
          condition: "review.ok && (review.value.changes || review.value.blocking)",
          body: [{ name: "revise" }],
        },
        { condition: null, body: [] },
      ],
    });
  });

  it("shows a function of the file that runs steps as one state", () => {
    const [read] = machine(`
const pollOnce = (i) => step(\`poll-\${i}\`, { returns: Schema.String }, Effect.succeed("x"));
const format = (text) => text.trim();
workflow("helper", { version: 1, payload: Schema.Struct({}) }, Effect.fn(function* () {
  yield* pollOnce(format(" 1 "));
}));`);
    expect(read?.body).toEqual([
      { type: "state", kind: "code", name: "pollOnce", match: null, line: 5 },
    ]);
  });

  it("reads nothing from a file that does not parse", () => {
    expect(machine(`workflow("broken", {`)).toEqual([]);
  });
});
