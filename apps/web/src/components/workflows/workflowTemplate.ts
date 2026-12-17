/** A new definitions file: one workflow named after the file, started by hand with a task. */
export function workflowTemplate(file: string): string {
  const name = file.replace(/\.(ts|mts|js|mjs)$/, "");
  return `// Run it from the Workflows page, or give it triggers to run by itself.
// Guide: https://github.com/pingdotgg/t3code/blob/main/skills/t3-workflows/SKILL.md
const { workflow, agent, ask, stop, title } = T3;

workflow(
  ${JSON.stringify(name)},
  {
    version: 1,
    // What a run starts with. Run on the Workflows page asks for these fields.
    payload: Schema.Struct({ task: Schema.String }),
    // To also run on a timer: payload: T3.Tick, triggers: [T3.every("1 day")]
  },
  Effect.fn(function* (payload) {
    yield* title(payload.task);
    const work = yield* agent("work", {
      project: "/path/to/project", // the project's folder, or its id
      brief: payload.task,
    });
    const answer = yield* ask("review", {
      title: \`Keep what was done for: \${payload.task}?\`,
      choices: ["keep", "undo"],
    });
    if (Option.isNone(answer) || answer.value.choice === "undo") {
      yield* agent("undo", { thread: work.thread, brief: "Undo the changes you made." });
      return yield* stop("undone");
    }
  }),
);
`;
}
