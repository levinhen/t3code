import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import * as ProviderSessionManager from "../../../orchestration-v2/ProviderSessionManager.ts";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as LocalBehaviorLog from "../../../telemetry/LocalBehaviorLog.ts";
import * as NextStepOffers from "../../../backlog/NextStepOffers.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { MessageToolkit } from "./tools.ts";

const handlers = {
  send_to_user: McpToolAccess.actsAsCaller((input) =>
    Effect.succeed({
      sentMessage: input.message,
      message: "Shown to the user. Don't repeat it.",
    }),
  ),
  suggest_next_steps: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const scope = yield* McpInvocationContext.McpInvocationContext.pipe(
        Effect.flatMap((context) =>
          McpInvocationContext.requireThreadScope(context, "suggest_next_steps"),
        ),
      );
      const seen = new Set<string>();
      const steps = input.steps.flatMap((step) => {
        const prompt = step.prompt.trim();
        if (prompt === "" || seen.has(prompt)) return [];
        seen.add(prompt);
        return [{ prompt, newThread: step.newThread === true }];
      });
      if (steps.length === 0) {
        return yield* new OrchestratorMcpFailure({
          code: "invalid_request",
          message: "Every step's `prompt` is empty.",
        });
      }
      const threads = yield* ThreadManagementService.ThreadManagementService;
      const threadId = scope.thread.threadId;
      const shell = yield* threads.getThreadShell(threadId).pipe(
        Effect.mapError(
          () =>
            new OrchestratorMcpFailure({
              code: "orchestration_error",
              message: "The calling thread could not be read.",
            }),
        ),
      );
      if (shell?.activeRunId == null) {
        return yield* new OrchestratorMcpFailure({
          code: "invalid_request",
          message: "Call suggest_next_steps during your turn, before your final message.",
        });
      }
      // Optional so toolkit tests need no session manager, offers or log; the server has them all.
      const sessions = yield* Effect.serviceOption(ProviderSessionManager.ProviderSessionManagerV2);
      const offered =
        Option.isSome(sessions) &&
        (yield* sessions.value.offerNextSteps({ threadId, runId: shell.activeRunId }));
      const offers = yield* Effect.serviceOption(NextStepOffers.NextStepOffers);
      if (offered && Option.isSome(offers)) {
        yield* offers.value.record({ threadId, runId: shell.activeRunId, steps });
      }
      const behaviorLog = yield* Effect.serviceOption(LocalBehaviorLog.LocalBehaviorLog);
      if (offered && Option.isSome(behaviorLog)) {
        yield* behaviorLog.value.record({
          event: "next_steps.offered",
          threadId,
          runId: shell.activeRunId,
          data: {
            steps,
            providerInstanceId: shell.providerInstanceId,
            model: shell.modelSelection.model,
          },
        });
      }
      return { message: "Shown once your turn ends. Finish your reply as planned." };
    }),
  ),
} satisfies McpToolAccess.Handlers<typeof MessageToolkit.tools>;

export const layer = McpToolAccess.toLayer(MessageToolkit, handlers);
