import type { ProjectScript } from "@t3tools/contracts/project";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { resolveProjectScripts } from "@t3tools/shared/projectScripts";
import { windowsSystem32Path } from "@t3tools/shared/windowsSystem";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";

import * as ProjectStore from "../orchestration-v2/ProjectStore.ts";
import * as ProcessRunner from "../processRunner.ts";
import * as ServerSettings from "../serverSettings.ts";
import { unsetInheritedRepositoryEnv } from "../vcs/VcsProcess.ts";
import type { ProjectCommandsNow } from "../workspace/TaskFolders.ts";

const COMMAND_TIMEOUT = "10 minutes";
const OUTPUT_TAIL_CHARS = 2000;

export interface WorktreeRemoveInput {
  /** The project's folder: the repository the worktree belongs to, or the project inside it. */
  readonly projectRoot: string;
  readonly worktreePath: string;
  /** Anything but permitted leaves the project's actions out. */
  readonly projectCommands: ProjectCommandsNow;
}

export class WorktreeRemoveHook extends Context.Service<
  WorktreeRemoveHook,
  {
    /**
     * Runs the project's `runOnWorktreeRemove` actions in order inside a worktree T3 is about to
     * delete. Never fails: a failed or timed-out action is logged and the deletion goes on.
     */
    readonly beforeRemove: (input: WorktreeRemoveInput) => Effect.Effect<void>;
  }
>()("t3/project/WorktreeRemoveHook") {}

export const make = Effect.gen(function* () {
  const processes = yield* ProcessRunner.ProcessRunner;
  const settings = yield* ServerSettings.ServerSettingsService;
  const projects = yield* ProjectStore.ProjectStoreV2;
  const hostEnvironment = yield* HostProcess.Environment;
  const platform = yield* HostProcess.Platform;
  const onWindows = yield* HostProcess.isWindows;

  const actionsFor = Effect.fn("WorktreeRemoveHook.actionsFor")(function* (projectRoot: string) {
    const [project] = yield* projects.listShells({ workspaceRoots: [projectRoot] });
    if (project === undefined) return [];
    const current = yield* settings.getSettings;
    return resolveProjectScripts(current, project).filter(
      (script) => script.runOnWorktreeRemove === true,
    );
  });

  const runAction = Effect.fn("WorktreeRemoveHook.runAction")(function* (
    script: ProjectScript,
    input: WorktreeRemoveInput,
  ) {
    const result = yield* processes.run({
      command: onWindows ? windowsSystem32Path(hostEnvironment, "cmd.exe") : "sh",
      args: [script.command],
      shell: true,
      cwd: input.worktreePath,
      env: {
        ...hostEnvironment,
        ...unsetInheritedRepositoryEnv(hostEnvironment, platform),
        T3CODE_PROJECT_ROOT: input.projectRoot,
        T3CODE_WORKTREE_PATH: input.worktreePath,
        NO_COLOR: "1",
      },
      timeout: COMMAND_TIMEOUT,
      timeoutBehavior: "timedOutResult",
      maxOutputBytes: 64 * 1024,
      outputMode: "truncate",
    });
    const details = {
      action: script.name,
      worktreePath: input.worktreePath,
      output: `${result.stdout}${result.stderr}`.trim().slice(-OUTPUT_TAIL_CHARS),
    };
    if (result.timedOut) {
      yield* Effect.logWarning(
        `worktree delete action timed out after ${COMMAND_TIMEOUT}`,
        details,
      );
    } else if (result.code !== 0) {
      yield* Effect.logWarning("worktree delete action failed", { ...details, code: result.code });
    } else {
      yield* Effect.logInfo("worktree delete action finished", details);
    }
  });

  const beforeRemove: WorktreeRemoveHook["Service"]["beforeRemove"] = (input) =>
    Effect.gen(function* () {
      const actions = yield* actionsFor(input.projectRoot);
      if (actions.length === 0) return;
      const commands =
        typeof input.projectCommands === "string"
          ? input.projectCommands
          : yield* input.projectCommands;
      if (commands !== "permitted") {
        yield* Effect.logInfo("worktree delete actions left out", {
          worktreePath: input.worktreePath,
          reason: commands,
        });
        return;
      }
      for (const action of actions) {
        yield* runAction(action, input).pipe(Effect.ignoreCause({ log: true }));
      }
    }).pipe(Effect.ignoreCause({ log: true }));

  return WorktreeRemoveHook.of({ beforeRemove });
});

/** For services built without the hook, as in tests: no actions run. */
export const beforeRemoveWith =
  (service: Option.Option<WorktreeRemoveHook["Service"]>) => (input: WorktreeRemoveInput) =>
    Option.match(service, {
      onNone: () => Effect.void,
      onSome: (hook) => hook.beforeRemove(input),
    });

export const layer = Layer.effect(WorktreeRemoveHook, make).pipe(
  Layer.provide(ProcessRunner.layer),
);
