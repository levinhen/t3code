import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import type { McpSchema, McpServer } from "effect/ai";

import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import * as HotSwapMcpDrain from "../providerKeeper/hotSwapMcpDrain.ts";
import * as McpInvocationContext from "./McpInvocationContext.ts";
import { isLiveCallerShell } from "./threadAccess.ts";

// The next server continues a held agent's run seconds after it answers /mcp.
const CONTINUED_RUN_WAIT = Duration.seconds(10);

/**
 * An agent a hot swap kept running can call before the next server has continued its run, and
 * every check for a live caller would refuse it. Its calls wait briefly for that run; a run that
 * never comes back leaves the call to fail as it would have. McpHttpServer installs it.
 */
export const middleware = Effect.gen(function* () {
  const threads = yield* ThreadManagement.ThreadManagementService;
  const hotSwapDrain = Option.getOrUndefined(
    yield* Effect.serviceOption(HotSwapMcpDrain.HotSwapMcpDrain),
  );
  const awaitContinuedRun = Effect.fn("HandedOverCalls.awaitContinuedRun")(
    function* (thread: McpInvocationContext.McpThreadCaller) {
      if (hotSwapDrain?.isDraining() === true) return;
      const live = threads
        .getThreadShell(thread.threadId)
        .pipe(Effect.map((shell) => isLiveCallerShell(shell, thread.providerInstanceId)));
      if (yield* live) return;
      const afterSequence = yield* threads.getThreadEventSequence(thread.threadId);
      // The run may have started before the sequence was read.
      if (yield* live) return;
      yield* threads
        .streamStoredEventsFrom({
          threadId: thread.threadId,
          afterSequence,
          eventType: "run.updated",
        })
        .pipe(
          (stream) =>
            hotSwapDrain === undefined
              ? stream
              : Stream.interruptWhen(stream, hotSwapDrain.awaitDraining),
          Stream.mapEffect(() => live),
          Stream.filter((isLive) => isLive),
          Stream.runHead,
        );
    },
    (wait) => wait.pipe(Effect.timeoutOption(CONTINUED_RUN_WAIT), Effect.ignore),
  );
  const handle: McpServer.middleware.Fn<never, McpSchema.McpErrorBase, never> = (
    effect,
    { method },
  ) =>
    method !== "tools/call"
      ? effect
      : Effect.flatMap(Effect.serviceOption(McpInvocationContext.McpInvocationContext), (scope) =>
          Option.isSome(scope) &&
          scope.value.handedOver === true &&
          scope.value.thread !== undefined
            ? Effect.andThen(awaitContinuedRun(scope.value.thread), effect)
            : effect,
        );
  return handle;
});
