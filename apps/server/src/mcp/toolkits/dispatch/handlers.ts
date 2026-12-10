import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { Toolkit } from "effect/ai";

import * as TaskGroupService from "../../../orchestration-v2/TaskGroupService.ts";
import * as TaskGroupStore from "../../../orchestration-v2/TaskGroupStore.ts";
import * as RoomService from "../../../room/RoomService.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import * as OrchestratorHandlers from "../orchestrator/handlers.ts";
import { OrchestratorToolkit } from "../orchestrator/tools.ts";
import * as ProjectHandlers from "../project/handlers.ts";
import { ProjectToolkit } from "../project/tools.ts";
import { type DispatchPorts, runDispatch } from "./dispatch.ts";
import { DispatchToolkit } from "./tools.ts";

const StartingTools = Toolkit.make(
  OrchestratorToolkit.tools.delegate_task,
  ProjectToolkit.tools.t3_thread_launch,
);

// Neither handler streams results or shapes the model's view of them.
const handlerContext = { preliminary: () => Effect.void, modelOutput: () => Effect.void };

export const layer = McpToolAccess.toLayer(
  DispatchToolkit,
  Effect.gen(function* () {
    // The same checks, modes and linked-environment routing as a direct call to either tool.
    const starting = yield* McpToolAccess.routedHandlers(StartingTools, {
      delegate_task: OrchestratorHandlers.handlers.delegate_task,
      t3_thread_launch: ProjectHandlers.handlers.t3_thread_launch,
    });
    const store = yield* Effect.serviceOption(TaskGroupStore.TaskGroupStore);
    const service = yield* Effect.serviceOption(TaskGroupService.TaskGroupService);
    const rooms = yield* Effect.serviceOption(RoomService.RoomService);
    const taskGroups: DispatchPorts<never, never>["taskGroups"] =
      Option.isNone(store) || Option.isNone(service)
        ? undefined
        : {
            get: (taskGroupId) =>
              store.value.getShell(taskGroupId).pipe(Effect.map(Option.getOrUndefined)),
            create: ({ taskGroupId, title, room }) =>
              service.value
                .create({ ...(taskGroupId === undefined ? {} : { taskGroupId }), title })
                .pipe(
                  Effect.tap(({ taskGroup }) =>
                    room && Option.isSome(rooms)
                      ? rooms.value.openForNewGroup(taskGroup.id)
                      : Effect.void,
                  ),
                  Effect.map(({ taskGroup }) => taskGroup.id),
                ),
          };
    return {
      t3_dispatch: McpToolAccess.actsAsCaller((input) =>
        runDispatch(input, {
          sub: (params) => starting.delegate_task(params, handlerContext),
          main: (params) => starting.t3_thread_launch(params, handlerContext),
          taskGroups,
        }),
      ),
    };
  }),
);
