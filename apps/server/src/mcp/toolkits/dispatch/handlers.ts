import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { Toolkit } from "effect/ai";

import * as Designs from "../../../design/Designs.ts";
import { subReportSchema } from "../../../orchestration-v2/ForkSubReports.ts";
import * as TaskGroupService from "../../../orchestration-v2/TaskGroupService.ts";
import * as TaskGroupStore from "../../../orchestration-v2/TaskGroupStore.ts";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as RoomService from "../../../room/RoomService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import * as OrchestratorHandlers from "../orchestrator/handlers.ts";
import { OrchestratorToolkit } from "../orchestrator/tools.ts";
import * as ProjectHandlers from "../project/handlers.ts";
import { ProjectToolkit } from "../project/tools.ts";
import { type ContinueParams, type DispatchPorts, runDispatch } from "./dispatch.ts";
import { DispatchToolkit } from "./tools.ts";

const CalledTools = Toolkit.make(
  OrchestratorToolkit.tools.delegate_task,
  OrchestratorToolkit.tools.task_status,
  OrchestratorToolkit.tools.t3_thread_send,
  OrchestratorToolkit.tools.t3_thread_interrupt,
  ProjectToolkit.tools.t3_thread_launch,
);

// Neither handler streams results or shapes the model's view of them.
const handlerContext = { preliminary: () => Effect.void, modelOutput: () => Effect.void };

export const layer = McpToolAccess.toLayer(
  DispatchToolkit,
  Effect.gen(function* () {
    // The same checks, modes and linked-environment routing as a direct call to either tool.
    const calls = yield* McpToolAccess.routedHandlers(CalledTools, {
      delegate_task: OrchestratorHandlers.handlers.delegate_task,
      task_status: OrchestratorHandlers.handlers.task_status,
      t3_thread_send: OrchestratorHandlers.handlers.t3_thread_send,
      t3_thread_interrupt: OrchestratorHandlers.handlers.t3_thread_interrupt,
      t3_thread_launch: ProjectHandlers.handlers.t3_thread_launch,
    });
    const threads = yield* ThreadManagementService.ThreadManagementService;
    const refuse = (message: string) =>
      Effect.fail(
        new OrchestratorMcpFailure({
          code: "invalid_request",
          message: `${message} Nothing was started for this item.`,
        }),
      );
    const unreadable = (cause: unknown) =>
      new OrchestratorMcpFailure({
        code: "orchestration_error",
        message: `Could not read the sub: ${String(cause)}`,
      });
    // Read here rather than with `task_status`, which would mark a finished sub's result read.
    const continueSub = Effect.fn("t3_dispatch.continueSub")(function* (params: ContinueParams) {
      const scope = yield* McpInvocationContext.McpInvocationContext;
      const callerThreadId = scope.thread?.threadId;
      const task =
        callerThreadId === undefined
          ? undefined
          : (yield* threads
              .getThreadRecords(callerThreadId, ["subagents"], { subagentIds: [params.taskId] })
              .pipe(Effect.mapError(unreadable))).subagents.find(
              (candidate) =>
                candidate.id === params.taskId &&
                candidate.origin === "app_owned" &&
                candidate.threadId === callerThreadId,
            );
      if (task === undefined) return yield* refuse(`No sub ${params.taskId} of yours.`);
      const threadId = task.childThreadId;
      if (threadId === null)
        return yield* refuse(
          "That sub runs in a linked environment, so `taskId` cannot reach it. Message its `remoteChild` with `t3_thread_send`, or start a new sub.",
        );
      const replaced = params.replace
        ? ThreadManagementService.latestActiveRun(
            yield* threads.getThreadRecords(threadId, ["runs"]).pipe(Effect.mapError(unreadable)),
          )?.id
        : undefined;
      const sent = yield* calls.t3_thread_send(
        {
          threadId,
          message: params.task,
          mode: "queue",
          ...(params.report === undefined ? {} : { outputSchema: subReportSchema(params.report) }),
          ...(params.clientRequestId === undefined
            ? {}
            : { clientRequestId: params.clientRequestId }),
        },
        handlerContext,
      );
      // Queued first, so the task never looks finished between the stop and the new turn. A retry
      // finds its own turn running and leaves it be.
      if (replaced !== undefined && replaced !== sent.runId) {
        yield* calls
          .t3_thread_interrupt(
            {
              threadId,
              runId: replaced,
              reason: "Its dispatcher replaced this turn's work.",
              ...(params.clientRequestId === undefined
                ? {}
                : { clientRequestId: `${params.clientRequestId}:replace` }),
            },
            handlerContext,
          )
          .pipe(
            Effect.catchCause((cause) =>
              Effect.logWarning("t3_dispatch could not stop a replaced sub turn", { cause }),
            ),
          );
      }
      return yield* calls.task_status({ taskId: sent.taskId ?? params.taskId }, handlerContext);
    });
    const designs = yield* Effect.serviceOption(Designs.Designs);
    const caller = Effect.gen(function* () {
      const scope = yield* McpInvocationContext.McpInvocationContext;
      return (yield* McpInvocationContext.requireThreadScope(scope, "t3_dispatch")).thread.threadId;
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
          sub: (params) => calls.delegate_task(params, handlerContext),
          main: (params) => calls.t3_thread_launch(params, handlerContext),
          continueSub,
          screens: Option.isNone(designs)
            ? undefined
            : {
                prepare: (params) =>
                  Effect.flatMap(caller, (threadId) =>
                    designs.value
                      .prepareScreen({ threadId, ...params })
                      .pipe(
                        Effect.catchTags({ DesignScreenRefusal: ({ message }) => refuse(message) }),
                      ),
                  ),
                start: (params) =>
                  Effect.flatMap(caller, (threadId) =>
                    designs.value.startScreen({ threadId, ...params }),
                  ),
              },
          taskGroups,
        }),
      ),
    };
  }),
);
