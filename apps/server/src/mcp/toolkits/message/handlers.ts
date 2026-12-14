import { OrchestratorMcpFailure } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import * as ProviderSessionManager from "../../../orchestration-v2/ProviderSessionManager.ts";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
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
  suggest_reply: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const scope = yield* McpInvocationContext.McpInvocationContext.pipe(
        Effect.flatMap((context) =>
          McpInvocationContext.requireThreadScope(context, "suggest_reply"),
        ),
      );
      const text = input.reply.trim();
      if (text === "") {
        return yield* new OrchestratorMcpFailure({
          code: "invalid_request",
          message: "`reply` is empty.",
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
          message: "Call suggest_reply during your turn, before your final message.",
        });
      }
      // Optional so toolkit tests need no session manager; the server always has one.
      const sessions = yield* Effect.serviceOption(ProviderSessionManager.ProviderSessionManagerV2);
      if (Option.isSome(sessions)) {
        yield* sessions.value.offerReplySuggestion({
          threadId,
          runId: shell.activeRunId,
          text,
        });
      }
      return { message: "Offered once your turn ends. Finish your reply as planned." };
    }),
  ),
} satisfies McpToolAccess.Handlers<typeof MessageToolkit.tools>;

export const layer = McpToolAccess.toLayer(MessageToolkit, handlers);
