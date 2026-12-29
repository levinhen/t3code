// The host-owned shared-tool bridge as workflow steps reach it. `sharedAction` decides when it
// may be called; this only finds the project and runs the bridge. Tests stand in for it.
import { ProjectId } from "@t3tools/contracts/baseSchemas";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import {
  type BridgeResult,
  bridgePath,
  invokeBridge,
  registryPath,
} from "../mcp/toolkits/sharedLocal/bridge.ts";
import * as ProjectService from "../project/ProjectService.ts";
import { projectOfWorkflowFolder } from "./WorkflowAgentThreads.ts";
import { isProjectPath } from "./WorkflowAgents.ts";

export class WorkflowSharedToolsError extends Schema.TaggedError<WorkflowSharedToolsError>()(
  "WorkflowSharedToolsError",
  { reason: Schema.String },
) {
  override get message(): string {
    return this.reason;
  }
}

export class WorkflowSharedTools extends Context.Service<
  WorkflowSharedTools,
  {
    /**
     * The real folder of the project a step of `workflow` acts for, when the host's registry opens
     * shared tools to it: `project` (an id or a folder), or the project of the workflow's folder.
     */
    readonly projectRoot: (input: {
      readonly workflow: string;
      readonly project: string | undefined;
    }) => Effect.Effect<string, WorkflowSharedToolsError>;
    /**
     * One bridge call in `root`. An error means T3 does not know how the call ended. It is never
     * interrupted once started, so a cancelled run cannot cut a write off halfway.
     */
    readonly call: (request: {
      readonly mode: "preview" | "action";
      readonly root: string;
      readonly input: {
        readonly operation: string;
        readonly arguments: Readonly<Record<string, unknown>>;
        readonly reason: string;
      };
    }) => Effect.Effect<BridgeResult, WorkflowSharedToolsError>;
  }
>()("t3/workflows/WorkflowSharedTools") {}

const refused = (reason: string) => new WorkflowSharedToolsError({ reason });

const make = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const projects = yield* ProjectService.ProjectService;
  const home = yield* HostProcess.HomeDirectory;

  // Read on every call, as the bridge reads its scopes: a project taken out stops at once.
  const registeredRoots = fs.readFileString(registryPath(home)).pipe(
    Effect.map(
      Schema.decodeUnknownOption(
        Schema.fromJsonString(Schema.Struct({ projects: Schema.Array(Schema.String) })),
      ),
    ),
    Effect.map((decoded) => (Option.isSome(decoded) ? decoded.value.projects : [])),
    Effect.flatMap((roots) =>
      Effect.forEach(roots, (root) => fs.realPath(root).pipe(Effect.option)),
    ),
    Effect.map((roots) => new Set(roots.flatMap((root) => Option.toArray(root)))),
    Effect.orElseSucceed(() => new Set<string>()),
  );

  const workspaceOf = Effect.fn("WorkflowSharedTools.workspaceOf")(function* (
    workflow: string,
    project: string | undefined,
  ) {
    const unread = () => refused("Could not read the projects.");
    if (project === undefined) {
      const shells = yield* projects.listShells().pipe(Effect.mapError(unread));
      const chosen = projectOfWorkflowFolder(workflow, shells);
      if ("reason" in chosen) {
        return yield* refused(
          `Could not tell which project this shared action is for. Give it a \`project\`.`,
        );
      }
      return shells.find((shell) => shell.id === chosen.id)!.workspaceRoot;
    }
    const found = isProjectPath(project)
      ? yield* projects.getByWorkspaceRoot(project).pipe(Effect.mapError(unread))
      : yield* projects.getById(ProjectId.make(project)).pipe(Effect.mapError(unread));
    if (Option.isNone(found)) return yield* refused(`No project ${project} is registered.`);
    return found.value.workspaceRoot;
  });

  return WorkflowSharedTools.of({
    projectRoot: Effect.fn("WorkflowSharedTools.projectRoot")(function* ({ workflow, project }) {
      const workspace = yield* workspaceOf(workflow, project);
      const exists = yield* fs.exists(bridgePath(home)).pipe(Effect.orElseSucceed(() => false));
      if (!exists) return yield* refused("This host has no shared-tool bridge.");
      const root = yield* fs
        .realPath(workspace)
        .pipe(Effect.mapError(() => refused(`The project folder ${workspace} is missing.`)));
      if (!(yield* registeredRoots).has(root)) {
        return yield* refused(`Shared tools are not opened to the project at ${root}.`);
      }
      return root;
    }),
    call: Effect.fn("WorkflowSharedTools.call")(({ mode, root, input }) =>
      Effect.tryPromise({
        // Never aborted: a write the bridge has begun is left to end on its own.
        try: () =>
          invokeBridge(
            home,
            { mode, input, project: root, cwd: root },
            new AbortController().signal,
          ),
        catch: (error) =>
          refused(error instanceof Error ? error.message : "The shared-tool bridge failed."),
      }).pipe(Effect.uninterruptible),
    ),
  });
});

export const layer = Layer.effect(WorkflowSharedTools, make);
