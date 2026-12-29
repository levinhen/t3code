// @effect-diagnostics-next-line nodeBuiltinImport:off - a synchronous digest of one id.
import * as NodeCrypto from "node:crypto";

import type { ProjectId } from "@t3tools/contracts/baseSchemas";
import { ProjectNotesError } from "@t3tools/contracts/project";
import { fileBasename } from "@t3tools/shared/path";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";

import * as ServerConfig from "../config.ts";
import * as ProjectStore from "../orchestration-v2/ProjectStore.ts";

export class ProjectNotes extends Context.Service<
  ProjectNotes,
  {
    /** The project's notes file, made empty the first time; later calls never touch its contents. */
    readonly ensure: (projectId: ProjectId) => Effect.Effect<string, ProjectNotesError>;
  }
>()("t3/project/ProjectNotes") {}

/** Where projects' notes folders live, as the server config tells clients. */
export const projectNotesRoot = (stateDir: string, path: Path.Path) => path.join(stateDir, "notes");

const NOTES_FILE = "notes.md";

// The folder reads as the project's folder name, and its suffix finds it again after the project
// moves or is renamed.
const folderSuffix = (projectId: ProjectId) =>
  `-${NodeCrypto.createHash("sha256").update(projectId).digest("hex").slice(0, 8)}`;

const folderLabel = (workspaceRoot: string) => {
  const name = fileBasename(workspaceRoot)
    .normalize("NFC")
    .replace(/[\\/:*?"<>|\p{Cc}]+/gu, "-")
    .replace(/^[.\s-]+/, "")
    .slice(0, 64)
    .trim();
  return name.length === 0 ? "project" : name;
};

const make = Effect.gen(function* () {
  const config = yield* ServerConfig.ServerConfig;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const projects = yield* ProjectStore.ProjectStoreV2;
  const root = projectNotesRoot(config.stateDir, path);

  const ensure = Effect.fn("ProjectNotes.ensure")(function* (projectId: ProjectId) {
    const fail = (message: string) => (cause: unknown) =>
      new ProjectNotesError({ projectId, message, cause });
    const project = yield* projects
      .getShell(projectId)
      .pipe(Effect.mapError(fail("Failed to look up the project.")));
    if (Option.isNone(project)) {
      return yield* new ProjectNotesError({ projectId, message: "The project no longer exists." });
    }
    yield* fs
      .makeDirectory(root, { recursive: true })
      .pipe(Effect.mapError(fail("Failed to create the notes folder.")));
    const suffix = folderSuffix(projectId);
    const existing = (yield* fs
      .readDirectory(root)
      .pipe(Effect.mapError(fail("Failed to read the notes folder.")))).find((name) =>
      name.endsWith(suffix),
    );
    const folder = path.join(
      root,
      existing ?? `${folderLabel(project.value.workspaceRoot)}${suffix}`,
    );
    yield* fs
      .makeDirectory(folder, { recursive: true })
      .pipe(Effect.mapError(fail("Failed to create the notes folder.")));
    const file = path.join(folder, NOTES_FILE);
    yield* fs.writeFileString(file, "", { flag: "wx" }).pipe(
      Effect.catchIf(
        (cause) => cause.reason._tag === "AlreadyExists",
        () => Effect.void,
      ),
      Effect.mapError(fail("Failed to create the notes file.")),
    );
    return file;
  });

  return ProjectNotes.of({ ensure });
});

export const layer = Layer.effect(ProjectNotes, make);
