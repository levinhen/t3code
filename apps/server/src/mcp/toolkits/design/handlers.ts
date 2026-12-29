import type { DesignBoard, DesignScreen } from "@t3tools/contracts/designs";
import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import { isListedThreadLineage } from "@t3tools/contracts/orchestrationV2";
import { DESIGN_REVIEW_QUESTION } from "@t3tools/shared/designStudio";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import * as Designs from "../../../design/Designs.ts";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { loadCaller } from "../../threadAccess.ts";
import { assertNotLinked } from "../../linkOrigin.ts";
import { DesignToolkit } from "./tools.ts";

const failure = (code: "invalid_request" | "orchestration_error", message: string) =>
  new OrchestratorMcpFailure({ code, message });

const listed = (screens: ReadonlyArray<DesignScreen>) =>
  screens.map(({ name }) => `“${name}”`).join(", ");

function nextFor(board: DesignBoard, awaiting: DesignScreen | null): string {
  const waiting = board.screens.filter(({ threadId }) => threadId === null);
  if (awaiting !== null) {
    return awaiting.threadId === null
      ? `Start one sub, for “${awaiting.name}”, with \`t3_dispatch\` and \`screen\`. T3 asks it for three directions. When it has finished, end your turn: the user picks one on the canvas and then tells you to start the others.`
      : `The user is choosing the look of “${awaiting.name}” on the canvas. Start no other screen until they tell you to.`;
  }
  return waiting.length === 0
    ? "Every screen has its sub. Send one more work with its `taskId`."
    : `Start one sub for each of ${listed(waiting)}, all in one \`t3_dispatch\` call with \`screen\`.${board.lead === null ? " Describe the same look in every `task`, down to colors, type and components, so the screens match." : ""} When all have finished, compare their navigation, shared copy and components, and send the fix to the sub of a screen that differs.`;
}

// Optional so toolkit tests need no designs; the server always has them.
const designService = Effect.serviceOption(Designs.Designs).pipe(
  Effect.flatMap(
    Option.match({
      onNone: () => Effect.fail(failure("orchestration_error", "Design pages are unavailable.")),
      onSome: Effect.succeed,
    }),
  ),
);

export const layer = McpToolAccess.toLayer(DesignToolkit, {
  t3_design_review: McpToolAccess.actsAsCaller((input, runId) =>
    Effect.gen(function* () {
      const scope = yield* McpInvocationContext.McpInvocationContext;
      const { thread } = yield* McpInvocationContext.requireThreadScope(scope, "t3_design_review");
      if (input.criticism) yield* assertNotLinked(yield* loadCaller(), "save design feedback");
      const designs = yield* designService;
      const feedback = yield* designs
        .review({ threadId: thread.threadId, runId, ...input })
        .pipe(
          Effect.mapError((error) =>
            failure(
              error.reason === "missing" ? "invalid_request" : "orchestration_error",
              error.message,
            ),
          ),
        );
      return { ...feedback, next: DESIGN_REVIEW_QUESTION };
    }),
  ),
  t3_design_screens: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const scope = yield* McpInvocationContext.McpInvocationContext;
      const { thread } = yield* McpInvocationContext.requireThreadScope(scope, "t3_design_screens");
      const threads = yield* ThreadManagementService.ThreadManagementService;
      const shell = yield* threads
        .getThreadShell(thread.threadId)
        .pipe(
          Effect.mapError(() =>
            failure("orchestration_error", "The calling thread could not be read."),
          ),
        );
      if (shell === null || !isListedThreadLineage(shell.lineage)) {
        return yield* failure(
          "invalid_request",
          "Only a thread the user talks to has a canvas. Report the screens to the agent that started you.",
        );
      }
      const designs = yield* designService;
      const { board, awaiting } = yield* designs
        .setScreens({
          threadId: thread.threadId,
          title: input.title,
          screens: input.screens,
          lead: input.lead ?? null,
        })
        .pipe(
          Effect.mapError((error) =>
            failure(
              error._tag === "DesignScreenRefusal" ? "invalid_request" : "orchestration_error",
              error.message,
            ),
          ),
        );
      return {
        folder: board.folder,
        screens: board.screens.map(({ name, threadId }) => ({ name, childThreadId: threadId })),
        next: nextFor(board, awaiting),
      };
    }),
  ),
});
