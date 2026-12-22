import { writeFileStringAtomically } from "@t3tools/shared/atomicWrite";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

const PLUGIN = "t3-workflows";
const DENIED_FILE = "run-workflow-denied.json";
const encodeJson = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));

const DENIED = encodeJson({
  decision: "deny",
  reason:
    "run_workflow is turned off in T3 Code. A workflow (工作流) here is a T3 workflow: find t3_workflow with tool_search, read its catalog and start the one that fits. If none fits, tell the user instead of scripting a substitute. For parallel agents, use subagents.",
});

const SKILL = `---
name: run-workflow
description: >-
  T3 Code workflows (工作流): saved, durable runs the user follows and approves on the Workflows page.
  Use whenever the user asks for a workflow or 工作流, or to release, watch or fix something with one.
  Replaces Antigravity's own \`run_workflow\` tool, which is turned off here.
---

# T3 Code workflows

In T3 Code, "workflow" and "工作流" mean a T3 workflow, never a script for \`run_workflow\`.

1. Find the tool: search \`t3_workflow\` with \`tool_search\`.
2. Its \`catalog\` action lists the workflows this project can start, each with the schema of its \`input\`.
3. One fits: \`start\` it, then tell the user what is running and what it will ask them to approve. The
   run goes on after your turn, so do not poll it or watch it with a script of your own.
4. None fits: say which ones exist and that none covers this, and ask whether to do the task directly
   or add a workflow for it.

If the search does not return \`t3_workflow\`, this project has no workflows. Tell the user.

To split a task over several agents, use subagents.
`;

const hooks = (platform: NodeJS.Platform) =>
  encodeJson({
    [PLUGIN]: {
      PreToolUse: [
        {
          matcher: "run_workflow",
          hooks: [
            {
              type: "command",
              // agy runs hooks in the plugin folder, through cmd on Windows and sh elsewhere.
              command: `${platform === "win32" ? "type" : "cat"} ${DENIED_FILE}`,
              timeout: 10,
            },
          ],
        },
      ],
    },
  });

/**
 * Points Antigravity's workflows at T3's. agy has no setting for its `run_workflow` tool, so a hook
 * refuses it, and a skill named like the built-in one replaces that one's instructions.
 *
 * The hook ships in a plugin because a config/hooks.json turns off Antigravity text generation. The
 * skill sits in config/skills because agy lists a plugin's skill beside the built-in of that name.
 */
export const replaceAntigravityWorkflows = Effect.fn("replaceAntigravityWorkflows")(
  function* (input: { readonly profileDirectory: string; readonly platform: NodeJS.Platform }) {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const config = path.join(input.profileDirectory, "config");
    const isLink = (target: string) =>
      fs.readLink(target).pipe(
        Effect.as(true),
        Effect.orElseSucceed(() => false),
      );
    /** Never writes through a link: it can lead to the user's own ~/.gemini. */
    const write = Effect.fnUntraced(function* (
      root: "plugins" | "skills",
      folder: string,
      files: Readonly<Record<string, string>>,
    ) {
      const directory = path.join(config, root, folder);
      for (const parent of [config, path.join(config, root), directory]) {
        if (yield* isLink(parent)) return;
      }
      for (const [name, contents] of Object.entries(files)) {
        const filePath = path.join(directory, name);
        const current = yield* fs
          .readFileString(filePath)
          .pipe(Effect.orElseSucceed(() => undefined));
        if (current === contents) continue;
        yield* fs.makeDirectory(directory, { recursive: true });
        yield* writeFileStringAtomically({ filePath, contents });
      }
    });
    yield* write("plugins", PLUGIN, {
      "plugin.json": encodeJson({ name: PLUGIN }),
      [DENIED_FILE]: DENIED,
      "hooks.json": hooks(input.platform),
    });
    yield* write("skills", "run-workflow", { "SKILL.md": SKILL });
  },
  Effect.catch((error) =>
    Effect.logWarning("Antigravity's workflows could not be pointed at T3 workflows.", { error }),
  ),
);
