import { type NodeId, TaskGroupId, type ThreadId } from "@t3tools/contracts/baseSchemas";
import type { DesignStep } from "@t3tools/contracts/designs";
import type { OrchestrationTaskGroupShell } from "@t3tools/contracts/orchestrationTaskGroup";
import { type OrchestratorMcpDelegateTaskInput, type OrchestratorMcpDelegateTaskResult, OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import * as Digest from "effect/crypto/Digest";
import * as Effect from "effect/Effect";
import * as Hex from "effect/encoding/Hex";
import * as Schema from "effect/Schema";
import type { Tool } from "effect/ai";

import { DEFAULT_WAKE_GROUP } from "../../../orchestration-v2/ForkWakeGroups.ts";
import * as TaskGroupStore from "../../../orchestration-v2/TaskGroupStore.ts";
import * as PeerForwarding from "../../../peer/PeerForwarding.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as ToolFailures from "../../ToolFailures.ts";
import type { ProjectToolkit } from "../project/tools.ts";
import type {
  DispatchInput,
  DispatchItem,
  DispatchItemError,
  DispatchMainResult,
  DispatchResult,
  DispatchSubResult,
} from "./tools.ts";

type LaunchTool = (typeof ProjectToolkit.tools)["t3_thread_launch"];
export type SubParams = OrchestratorMcpDelegateTaskInput;
export type MainParams = Tool.Parameters<LaunchTool>;
/** More work for a sub the caller started: sent to its thread, after or instead of its turn. */
export interface ContinueParams {
  readonly taskId: NodeId;
  readonly task: SubParams["task"];
  readonly replace: boolean;
  readonly report?: SubParams["report"];
  readonly clientRequestId?: SubParams["clientRequestId"];
}

/** Any failure a port reports; the item's result carries its message. */
export interface DispatchPortFailure {
  readonly _tag: string;
  readonly message: string;
}

/** What `t3_dispatch` runs each item with: `delegate_task` and `t3_thread_launch` as /mcp runs them. */
export interface DispatchPorts<RS, RM> {
  readonly sub: (
    params: SubParams,
  ) => Effect.Effect<OrchestratorMcpDelegateTaskResult, DispatchPortFailure, RS>;
  readonly main: (
    params: MainParams,
  ) => Effect.Effect<Tool.Success<LaunchTool>, DispatchPortFailure, RM>;
  readonly continueSub: (
    params: ContinueParams,
  ) => Effect.Effect<OrchestratorMcpDelegateTaskResult, DispatchPortFailure, RS>;
  /** The caller's design canvas, for a sub that makes one of its screens. */
  readonly screens:
    | {
        readonly prepare: (input: {
          readonly screen: string;
          readonly task: string;
        }) => Effect.Effect<
          { readonly task: string; readonly step: DesignStep | null },
          DispatchPortFailure,
          RS
        >;
        readonly start: (input: {
          readonly screen: string;
          readonly childThreadId: ThreadId;
          readonly step: DesignStep | null;
        }) => Effect.Effect<void, DispatchPortFailure, RS>;
      }
    | undefined;
  readonly taskGroups:
    | {
        readonly get: (
          taskGroupId: TaskGroupId,
        ) => Effect.Effect<OrchestrationTaskGroupShell | undefined, DispatchPortFailure>;
        /** Opens the new group's room chat unless `room` is false, as for a group the user makes. */
        readonly create: (input: {
          readonly taskGroupId: TaskGroupId | undefined;
          readonly title: string;
          readonly room: boolean;
        }) => Effect.Effect<TaskGroupId, DispatchPortFailure>;
      }
    | undefined;
}

const SUB_FIELDS = [
  "task",
  "taskId",
  "replace",
  "screen",
  "target",
  "role",
  "isolation",
  "wakeGroup",
  "report",
] as const satisfies ReadonlyArray<keyof DispatchItem>;
const MAIN_FIELDS = [
  "message",
  "environmentId",
  "projectId",
  "scratch",
  "generateTitle",
  "modelSelection",
  "workspaceStrategy",
  "attachments",
  "outputSchema",
  "taskGroup",
] as const satisfies ReadonlyArray<keyof DispatchItem>;

/** What a new sub is started with; a sub given more work keeps its own. */
const NEW_SUB_FIELDS = [
  "title",
  "screen",
  "target",
  "role",
  "isolation",
  "runtimeMode",
  "interactionMode",
  "wakeGroup",
] as const satisfies ReadonlyArray<keyof DispatchItem>;

const OTHER_KIND_HINTS: Partial<Record<keyof DispatchItem, string>> = {
  task: "a main thread's first prompt goes in `message`",
  message: "a sub's brief goes in `task`",
  target: "for main, use `modelSelection`, `environmentId` and `projectId`",
  modelSelection: "for sub, use `target`",
  environmentId: "for sub, use `target.environmentId`",
  projectId: "for sub, use `target.projectId` with `target.environmentId`",
  isolation: "for main, use `workspaceStrategy`",
  workspaceStrategy: "for sub, use `isolation`",
};

/** Clients that fill every optional field send these for "unset", so they never count as misplaced. */
const isSet = (value: unknown): boolean =>
  value !== undefined &&
  value !== null &&
  value !== "" &&
  value !== false &&
  value !== "inherit" &&
  !(Array.isArray(value) && value.length === 0) &&
  !(typeof value === "object" && !Array.isArray(value) && Object.keys(value).length === 0);

const pick = <T extends object, K extends keyof T>(value: T, keys: ReadonlyArray<K>): Pick<T, K> =>
  Object.fromEntries(
    keys.flatMap((key) => (value[key] === undefined ? [] : [[key, value[key]]])),
  ) as Pick<T, K>;

const itemError = (
  kind: DispatchItem["kind"],
  code: DispatchItemError["error"]["code"],
  message: string,
): DispatchItemError => ({ kind, error: { code, message } });

const isFailure = Schema.is(OrchestratorMcpFailure);

const failureOf = (kind: DispatchItem["kind"], error: DispatchPortFailure): DispatchItemError =>
  isFailure(error)
    ? itemError(kind, error.code, error.message)
    : itemError(kind, "orchestration_error", error.message || "The item failed.");

type GroupChoice = Exclude<DispatchItem["taskGroup"], undefined | "inherit" | "none">;

const groupKey = (choice: GroupChoice) =>
  "id" in choice ? `id:${choice.id}` : `new:${choice.new.title}`;

const NOTHING_STARTED = "Nothing was started for this item.";

/** Why T3 refuses an item before starting it. `remote`: its `environmentId` names a linked one. */
export function itemProblem(item: DispatchItem, remote: boolean): string | undefined {
  const otherKind = item.kind === "sub" ? "main" : "sub";
  const misplaced = (item.kind === "sub" ? MAIN_FIELDS : SUB_FIELDS).filter((key) =>
    isSet(item[key]),
  );
  if (misplaced.length > 0) {
    const names = misplaced.map((key) => `\`${key}\``).join(", ");
    const hints = misplaced.flatMap((key) => OTHER_KIND_HINTS[key] ?? []);
    return `${names} ${misplaced.length === 1 ? "is" : "are"} for kind '${otherKind}', not '${item.kind}'${hints.map((hint) => `; ${hint}`).join("")}. ${NOTHING_STARTED}`;
  }
  if (item.kind === "sub") {
    if (item.task === undefined)
      return `A 'sub' item needs \`task\`, the child's brief. ${NOTHING_STARTED}`;
    if (item.taskId !== undefined) {
      const kept = NEW_SUB_FIELDS.filter((key) => isSet(item[key]));
      return kept.length === 0
        ? undefined
        : `${kept.map((key) => `\`${key}\``).join(", ")} ${kept.length === 1 ? "starts" : "start"} a new sub; the sub \`taskId\` names keeps its own. ${NOTHING_STARTED}`;
    }
    if (item.replace === true)
      return `\`replace\` needs \`taskId\`, the sub whose turn it stops. ${NOTHING_STARTED}`;
    if (isSet(item.screen)) {
      if (remote)
        return `The canvas shows files of this environment, so a sub in a linked one cannot make \`screen\`. ${NOTHING_STARTED}`;
      if (isSet(item.isolation))
        return `All screens of a canvas are made in this checkout; omit \`isolation\`. ${NOTHING_STARTED}`;
    }
    return item.report !== undefined && remote
      ? `\`report\` is not available for a sub in a linked environment; put what you need back in \`task\`. ${NOTHING_STARTED}`
      : undefined;
  }
  if (item.title === undefined) return `A 'main' item needs \`title\`. ${NOTHING_STARTED}`;
  if (typeof item.taskGroup === "object" && remote)
    return `\`taskGroup\` puts threads of this environment in a group; omit it with \`environmentId\`. ${NOTHING_STARTED}`;
  return undefined;
}

/** A retry with the same key reuses the group the first call made, as its threads are replayed. */
const newGroupId = Effect.fn("t3_dispatch.newGroupId")(function* (
  namespace: string,
  clientRequestId: string,
  title: string,
) {
  const crypto = yield* Digest.Digest;
  // @effect-diagnostics-next-line globalJsonInEffect:off - a JSON tuple keeps the parts apart.
  const bytes = new TextEncoder().encode(JSON.stringify([namespace, clientRequestId, title]));
  const hex = Hex.encode(yield* crypto.digest(Digest.sha256, bytes));
  // Shaped like the UUIDs groups get elsewhere, since the id also names the group's folder.
  return TaskGroupId.make(
    `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`,
  );
});

/** The canvas adds its rules to the brief, then learns which thread makes the screen. */
const startScreen = Effect.fn("t3_dispatch.startScreen")(function* <RS, RM>(
  ports: DispatchPorts<RS, RM>,
  { screen, task }: { readonly screen: string; readonly task: string },
  start: (
    task: string,
  ) => Effect.Effect<OrchestratorMcpDelegateTaskResult, DispatchPortFailure, RS>,
) {
  const canvas = ports.screens;
  if (canvas === undefined)
    return yield* new OrchestratorMcpFailure({
      code: "orchestration_error",
      message: `Design canvases are unavailable here. ${NOTHING_STARTED}`,
    });
  const prepared = yield* canvas.prepare({ screen, task });
  const result = yield* start(prepared.task);
  if (result.childThreadId !== null)
    yield* canvas.start({ screen, childThreadId: result.childThreadId, step: prepared.step });
  return result;
});

/**
 * Starts each item as `delegate_task` (sub) or `t3_thread_launch` (main) would, in order of the
 * results. A refused or failed item starts nothing and does not stop the others; nothing that
 * started is undone. With `clientRequestId`, each item replays under its own derived key.
 */
export const runDispatch = Effect.fn("t3_dispatch.run")(function* <RS, RM>(
  input: DispatchInput,
  ports: DispatchPorts<RS, RM>,
) {
  const scope = yield* McpInvocationContext.McpInvocationContext;
  const problems = input.tasks.map((item) =>
    itemProblem(
      item,
      PeerForwarding.remoteTarget(
        scope,
        item.kind === "sub" ? item.target?.environmentId : item.environmentId,
      ) !== undefined,
    ),
  );

  const screens = new Set<string>();
  for (const [index, { screen }] of input.tasks.entries()) {
    if (!isSet(screen) || problems[index] !== undefined) continue;
    if (screens.has(screen!))
      problems[index] = `Another item of this call makes “${screen}” already. ${NOTHING_STARTED}`;
    screens.add(screen!);
  }

  // Groups first, one per distinct choice, so items sharing a new title share its group.
  const groups = new Map<string, TaskGroupId | DispatchItemError>();
  for (const [index, item] of input.tasks.entries()) {
    const choice = item.taskGroup;
    if (problems[index] !== undefined || item.kind !== "main" || typeof choice !== "object")
      continue;
    const key = groupKey(choice);
    if (groups.has(key)) continue;
    const { taskGroups } = ports;
    if (taskGroups === undefined) {
      groups.set(
        key,
        itemError("main", "orchestration_error", "Task groups are unavailable here."),
      );
      continue;
    }
    if ("id" in choice) {
      const group = yield* taskGroups
        .get(choice.id)
        .pipe(Effect.catch((error) => Effect.succeed(failureOf("main", error))));
      groups.set(
        key,
        group !== undefined && "error" in group
          ? group
          : group === undefined
            ? itemError(
                "main",
                "invalid_request",
                `Task group ${choice.id} was not found. ${NOTHING_STARTED}`,
              )
            : group.archivedAt !== null
              ? itemError(
                  "main",
                  "invalid_request",
                  `Task group ${choice.id} is completed. Pass another group or {new:{title}}. ${NOTHING_STARTED}`,
                )
              : choice.id,
      );
      continue;
    }
    const taskGroupId =
      input.clientRequestId === undefined
        ? undefined
        : yield* newGroupId(scope.requestNamespace, input.clientRequestId, choice.new.title);
    groups.set(
      key,
      yield* taskGroups
        .create({ taskGroupId, title: choice.new.title, room: choice.new.room !== false })
        .pipe(Effect.catch((error) => Effect.succeed(failureOf("main", error)))),
    );
  }

  const run = Effect.fn("t3_dispatch.item")(function* (
    item: DispatchItem,
    index: number,
  ): Effect.fn.Return<DispatchSubResult | DispatchMainResult | DispatchItemError, never, RS | RM> {
    const problem = problems[index];
    if (problem !== undefined) return itemError(item.kind, "invalid_request", problem);
    const key =
      input.clientRequestId === undefined
        ? {}
        : { clientRequestId: `${input.clientRequestId}#${index}` };
    // Each call notes its own failure code; this one reports its items in its result.
    const isolated = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
      effect.pipe(Effect.provideService(ToolFailures.ToolCallFailure, {}));
    if (item.kind === "sub") {
      const task = item.task;
      if (task === undefined) return itemError("sub", "invalid_request", NOTHING_STARTED);
      if (item.taskId !== undefined)
        return yield* isolated(
          ports.continueSub({
            taskId: item.taskId,
            task,
            replace: item.replace === true,
            ...pick(item, ["report"]),
            ...key,
          }),
        ).pipe(
          Effect.map((result): DispatchSubResult => ({ kind: "sub", ...result })),
          Effect.catch((error) => Effect.succeed(failureOf("sub", error))),
        );
      const { screen, ...subFields } = pick(item, SUB_FIELDS);
      const start = (brief: string) =>
        ports.sub({
          ...subFields,
          ...pick(item, ["title", "runtimeMode", "interactionMode"]),
          ...(isSet(screen) && item.title === undefined ? { title: screen } : {}),
          task: brief,
          wakeGroup: item.wakeGroup ?? DEFAULT_WAKE_GROUP,
          ...key,
        });
      return yield* isolated(
        isSet(screen) ? startScreen(ports, { screen: screen!, task }, start) : start(task),
      ).pipe(
        Effect.map((result): DispatchSubResult => ({ kind: "sub", ...result })),
        Effect.catch((error) => Effect.succeed(failureOf("sub", error))),
      );
    }
    const title = item.title;
    if (title === undefined) return itemError("main", "invalid_request", NOTHING_STARTED);
    const choice = item.taskGroup;
    const group = typeof choice === "object" ? groups.get(groupKey(choice)) : undefined;
    if (group !== undefined && typeof group === "object") return group;
    const { taskGroup: _taskGroup, ...launchFields } = pick(item, MAIN_FIELDS);
    const launch = isolated(
      ports.main({
        ...launchFields,
        title,
        ...(item.runtimeMode === undefined || item.runtimeMode === "inherit"
          ? {}
          : { runtimeMode: item.runtimeMode }),
        ...(item.interactionMode === undefined || item.interactionMode === "inherit"
          ? {}
          : { interactionMode: item.interactionMode }),
        ...key,
      }),
    ).pipe(
      Effect.map((result): DispatchMainResult => ({
        kind: "main",
        ...result,
        ...(group === undefined ? {} : { taskGroupId: group }),
      })),
    );
    const chosen = choice === "none" ? null : group;
    return yield* (
      chosen === undefined
        ? launch
        : launch.pipe(Effect.provideService(TaskGroupStore.LaunchTaskGroup, chosen))
    ).pipe(Effect.catch((error) => Effect.succeed(failureOf("main", error))));
  });

  const results = yield* Effect.forEach(input.tasks, run, { concurrency: 4 });
  return { results } satisfies DispatchResult;
});
