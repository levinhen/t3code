// oxlint-disable-next-line effecttsgo/node-builtin-import -- runs the hook the way agy does, through the shell.
import * as NodeChildProcess from "node:child_process";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { symlinksSupported } from "@t3tools/shared/testing/symlinks";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

import { isAntigravityTextGenerationAvailable } from "./acp/AntigravityConfig.ts";
import { discoverAntigravitySkills } from "./Drivers/AntigravitySkills.ts";
import { replaceAntigravityWorkflows } from "./ForkAntigravityWorkflows.ts";

const decodeHooks = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Struct({
      "t3-workflows": Schema.Struct({
        PreToolUse: Schema.Tuple([
          Schema.Struct({
            matcher: Schema.String,
            hooks: Schema.Tuple([Schema.Struct({ command: Schema.String })]),
          }),
        ]),
      }),
    }),
  ),
);
const decodeJson = Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Unknown));

it.layer(NodeServices.layer)("replaceAntigravityWorkflows", (it) => {
  it.effect("refuses agy's run_workflow and replaces its skill, keeping text generation", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* fs.makeTempDirectoryScoped();
      const profileDirectory = path.join(root, "profile");
      const platform = yield* HostProcess.Platform;
      const builtin = path.join(
        profileDirectory,
        "antigravity-acp",
        "builtin",
        "skills",
        "run-workflow",
      );
      yield* fs.makeDirectory(builtin, { recursive: true });
      yield* fs.writeFileString(
        path.join(builtin, "SKILL.md"),
        "---\nname: run-workflow\ndescription: Write a script.\n---\n",
      );

      yield* replaceAntigravityWorkflows({ profileDirectory, platform });

      const plugin = path.join(profileDirectory, "config", "plugins", "t3-workflows");
      const [gate] = decodeHooks(yield* fs.readFileString(path.join(plugin, "hooks.json")))[
        "t3-workflows"
      ].PreToolUse;
      expect(gate.matcher).toBe("run_workflow");
      const output = NodeChildProcess.execSync(gate.hooks[0].command, {
        cwd: plugin,
        encoding: "utf8",
      });
      expect(decodeJson(output)).toEqual({
        decision: "deny",
        reason: expect.stringContaining("t3_workflow"),
      });
      expect(yield* isAntigravityTextGenerationAvailable(profileDirectory)).toBe(true);

      const skill = path.join(profileDirectory, "config", "skills", "run-workflow", "SKILL.md");
      const discovered = yield* discoverAntigravitySkills({
        cwd: path.join(root, "workspace"),
        userHome: path.join(root, "home"),
        profileDirectory,
        expandsHome: true,
      });
      expect(discovered.map(({ name, path: skillPath }) => [name, skillPath])).toEqual([
        ["run-workflow", skill],
      ]);

      const current = yield* fs.readFileString(skill);
      yield* fs.writeFileString(skill, "from an older build");
      yield* replaceAntigravityWorkflows({ profileDirectory, platform });
      expect(yield* fs.readFileString(skill)).toBe(current);
    }),
  );

  it.effect.skipIf(!symlinksSupported)("writes nothing into folders linked from the profile", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* fs.makeTempDirectoryScoped();
      const config = path.join(root, "profile", "config");
      yield* fs.makeDirectory(config, { recursive: true });
      for (const name of ["plugins", "skills"]) {
        yield* fs.makeDirectory(path.join(root, "home", name), { recursive: true });
        yield* fs.symlink(path.join(root, "home", name), path.join(config, name));
      }

      yield* replaceAntigravityWorkflows({
        profileDirectory: path.join(root, "profile"),
        platform: yield* HostProcess.Platform,
      });

      expect(yield* fs.readDirectory(path.join(root, "home", "plugins"))).toEqual([]);
      expect(yield* fs.readDirectory(path.join(root, "home", "skills"))).toEqual([]);
    }),
  );
});
