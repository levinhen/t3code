import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { ProjectId } from "@t3tools/contracts/baseSchemas";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";

import * as ProjectService from "../project/ProjectService.ts";
import * as WorkflowSharedTools from "./WorkflowSharedTools.ts";

// Echoes the request it was given, as a bridge answers.
const ECHO = `import json,sys
req=json.load(sys.stdin)
print(json.dumps({"output": json.dumps(req, sort_keys=True), "exitCode": 0, "truncated": False}))
`;

it.effect("finds a registered project, refuses others, and hands the bridge its request", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const home = yield* fs.makeTempDirectoryScoped({ prefix: "t3-shared-home-" });
    const app = path.join(home, "code", "app");
    const other = path.join(home, "code", "other");
    yield* fs.makeDirectory(app, { recursive: true });
    yield* fs.makeDirectory(other, { recursive: true });
    const bridgeDir = path.join(home, ".t3", "shared", "mcp");
    yield* fs.makeDirectory(bridgeDir, { recursive: true });
    yield* fs.writeFileString(
      path.join(bridgeDir, "registry.json"),
      JSON.stringify({ projects: [app] }),
    );

    const shells = [
      { id: ProjectId.make("p-app"), workspaceRoot: app },
      { id: ProjectId.make("p-other"), workspaceRoot: other },
    ];
    // Only what finding a project reads.
    const projects = Layer.succeed(ProjectService.ProjectService, {
      listShells: () => Effect.succeed(shells as never),
      getById: (id: ProjectId) =>
        Effect.succeed(Option.fromNullishOr(shells.find((shell) => shell.id === id)) as never),
      getByWorkspaceRoot: (root: string) =>
        Effect.succeed(
          Option.fromNullishOr(shells.find((shell) => shell.workspaceRoot === root)) as never,
        ),
    } as unknown as ProjectService.ProjectService["Service"]);
    yield* Effect.gen(function* () {
      const tools = yield* WorkflowSharedTools.WorkflowSharedTools;
      const refusal = (workflow: string, project: string | undefined) =>
        tools.projectRoot({ workflow, project }).pipe(
          Effect.flip,
          Effect.map((error) => error.reason),
        );
      // No bridge on this host yet.
      assert.include(yield* refusal("app/ship", undefined), "no shared-tool bridge");
      yield* fs.writeFileString(path.join(bridgeDir, "bridge.py"), ECHO);

      const root = yield* fs.realPath(app);
      assert.equal(yield* tools.projectRoot({ workflow: "app/ship", project: undefined }), root);
      assert.equal(yield* tools.projectRoot({ workflow: "ship", project: "p-app" }), root);
      assert.equal(yield* tools.projectRoot({ workflow: "ship", project: app }), root);
      assert.include(yield* refusal("other/ship", undefined), "not opened");
      assert.include(yield* refusal("ship", "p-other"), "not opened");
      assert.include(yield* refusal("ship", "p-gone"), "No project p-gone");
      assert.include(yield* refusal("ship", undefined), "Give it a `project`");

      const input = { operation: "cd.release", arguments: { dry_run: false }, reason: "Ship it" };
      const echoed = yield* tools.call({ mode: "action", root, input });
      assert.deepStrictEqual(JSON.parse(echoed.output), {
        cwd: root,
        input,
        mode: "action",
        project: root,
      });

      // Taken out of the registry, the project stops at once, with no restart.
      yield* fs.writeFileString(
        path.join(bridgeDir, "registry.json"),
        JSON.stringify({ projects: [] }),
      );
      assert.include(yield* refusal("app/ship", undefined), "not opened");

      yield* fs.writeFileString(path.join(bridgeDir, "bridge.py"), "print('not json')\n");
      assert.include(
        (yield* tools.call({ mode: "action", root, input }).pipe(Effect.flip)).reason,
        "invalid response",
      );
    }).pipe(
      Effect.provide(WorkflowSharedTools.layer.pipe(Layer.provide(projects))),
      Effect.provideService(HostProcess.HomeDirectory, home),
    );
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);
