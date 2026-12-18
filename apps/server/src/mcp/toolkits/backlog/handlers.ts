import { BacklogItemId, OrchestratorMcpFailure, type BacklogError } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import * as Backlog from "../../../backlog/Backlog.ts";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { BacklogToolkit } from "./tools.ts";

const failure = (code: "invalid_request" | "orchestration_error", message: string) =>
  new OrchestratorMcpFailure({ code, message });

const fromBacklogError = (error: BacklogError) =>
  failure(
    error.reason === "unknown-project" ? "invalid_request" : "orchestration_error",
    error.message,
  );

// Optional so toolkit tests need no backlog; the server always has it.
const backlog = Effect.serviceOption(Backlog.Backlog).pipe(
  Effect.flatMap(
    Option.match({
      onNone: () => Effect.fail(failure("orchestration_error", "The backlog is unavailable.")),
      onSome: Effect.succeed,
    }),
  ),
);

const list = backlog.pipe(
  Effect.flatMap((service) => service.list()),
  Effect.mapError((error) => (error._tag === "BacklogError" ? fromBacklogError(error) : error)),
  Effect.map(({ items }) => ({
    items: items.map((item) => ({
      itemId: item.id,
      text: item.text,
      projectId: item.projectId,
      createdAt: item.createdAt,
    })),
    message: items.length === 0 ? "The list is empty." : `${items.length} item(s), newest first.`,
  })),
);

const change = Effect.fn("BacklogTool.change")(function* (input: {
  readonly action: "add" | "remove";
  readonly text?: string;
  readonly itemId?: string;
}) {
  const service = yield* backlog;
  if (input.action === "remove") {
    const itemId = input.itemId?.trim();
    if (!itemId) return yield* failure("invalid_request", "remove needs `itemId`.");
    const { item } = yield* service
      .remove({ id: BacklogItemId.make(itemId) })
      .pipe(Effect.mapError(fromBacklogError));
    return { message: item === null ? "No item has that id." : "Removed." };
  }
  const text = input.text?.trim();
  if (!text) return yield* failure("invalid_request", "add needs `text`.");
  const scope = yield* McpInvocationContext.McpInvocationContext.pipe(
    Effect.flatMap((context) => McpInvocationContext.requireThreadScope(context, "t3_backlog")),
  );
  const threads = yield* ThreadManagementService.ThreadManagementService;
  const shell = yield* threads
    .getThreadShell(scope.thread.threadId)
    .pipe(
      Effect.mapError(() =>
        failure("orchestration_error", "The calling thread could not be read."),
      ),
    );
  if (shell === null) {
    return yield* failure("orchestration_error", "The calling thread could not be read.");
  }
  const item = yield* service
    .add({
      text,
      projectId: shell.projectId,
      taskGroupId: shell.taskGroupId ?? null,
      sourceThreadId: shell.id,
    })
    .pipe(Effect.mapError(fromBacklogError));
  return { itemId: item.id, message: "Saved to the user's To start list." };
});

export const layer = McpToolAccess.toLayer(BacklogToolkit, {
  t3_backlog: McpToolAccess.either(
    (input) => input.action === "list",
    McpToolAccess.reads(() => list),
    McpToolAccess.actsAsCaller((input) =>
      change({
        action: input.action === "remove" ? "remove" : "add",
        ...(input.text === undefined ? {} : { text: input.text }),
        ...(input.itemId === undefined ? {} : { itemId: input.itemId }),
      }),
    ),
  ),
});
