import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { ProjectId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationProjectShell } from "@t3tools/contracts/orchestrationProject";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";

import * as ServerConfig from "../config.ts";
import * as ProjectStore from "../orchestration-v2/ProjectStore.ts";
import * as ProjectNotes from "./ProjectNotes.ts";

const projectId = ProjectId.make("project-1");
let workspaceRoot = "/Users/someone/code/my-app";

const layerNotes = ProjectNotes.layer.pipe(
  Layer.provide(
    Layer.mock(ProjectStore.ProjectStoreV2)({
      getShell: (id) =>
        Effect.succeed(
          id === projectId
            ? Option.some({ id, workspaceRoot } as OrchestrationProjectShell)
            : Option.none(),
        ),
    }),
  ),
);

it.layer(
  ServerConfig.layerTest(process.cwd(), { prefix: "t3-project-notes-" }).pipe(
    Layer.provideMerge(NodeServices.layer),
  ),
)("ProjectNotes", (it) => {
  it.effect("keeps one notes file per project and never overwrites it", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const { stateDir } = yield* ServerConfig.ServerConfig;
      const notes = yield* ProjectNotes.ProjectNotes;

      const file = yield* notes.ensure(projectId);
      assert.equal(path.dirname(path.dirname(file)), path.join(stateDir, "notes"));
      assert.match(path.basename(path.dirname(file)), /^my-app-[0-9a-f]{8}$/);
      assert.equal(yield* fs.readFileString(file), "");

      yield* fs.writeFileString(file, "- remember this\n");
      workspaceRoot = "/Users/someone/code/renamed-app";

      assert.equal(yield* notes.ensure(projectId), file);
      assert.equal(yield* fs.readFileString(file), "- remember this\n");
    }).pipe(Effect.provide(layerNotes)),
  );

  it.effect("fails for a project that does not exist", () =>
    Effect.gen(function* () {
      const notes = yield* ProjectNotes.ProjectNotes;
      const error = yield* Effect.flip(notes.ensure(ProjectId.make("missing")));
      assert.equal(error._tag, "ProjectNotesError");
    }).pipe(Effect.provide(layerNotes)),
  );
});
