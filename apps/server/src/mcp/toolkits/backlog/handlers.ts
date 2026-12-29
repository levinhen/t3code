import { BacklogItemId, type BacklogError } from "@t3tools/contracts/backlog";
import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import * as DateTime from "effect/DateTime";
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
    error.reason === "unavailable" ? "orchestration_error" : "invalid_request",
    error.message,
  );

/** A reminder an agent sets must parse and lie ahead, which catches a wrong year or zone. */
export const futureReminder = Effect.fn("BacklogTool.futureReminder")(function* (remindAt: string) {
  const parsed = DateTime.make(remindAt.trim());
  if (Option.isNone(parsed)) {
    return yield* failure("invalid_request", "`remindAt` must be an ISO 8601 time with an offset.");
  }
  if (DateTime.toEpochMillis(parsed.value) <= DateTime.toEpochMillis(yield* DateTime.now)) {
    return yield* failure("invalid_request", "`remindAt` is in the past.");
  }
  return DateTime.formatIso(parsed.value);
});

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
      ...(item.remindAt ? { remindAt: item.remindAt } : {}),
    })),
    message: items.length === 0 ? "The list is empty." : `${items.length} item(s), newest first.`,
  })),
);

const change = Effect.fn("BacklogTool.change")(function* (input: {
  readonly action: "add" | "remind" | "remove";
  readonly text?: string;
  readonly itemId?: string;
  readonly remindAt?: string | null;
}) {
  const service = yield* backlog;
  if (input.action !== "add") {
    const itemId = input.itemId?.trim();
    if (!itemId) return yield* failure("invalid_request", `${input.action} needs \`itemId\`.`);
    const id = BacklogItemId.make(itemId);
    if (input.action === "remove") {
      const { item } = yield* service.remove({ id }).pipe(Effect.mapError(fromBacklogError));
      return { message: item === null ? "No item has that id." : "Removed." };
    }
    if (input.remindAt === undefined) {
      return yield* failure("invalid_request", "remind needs `remindAt`, or null to clear it.");
    }
    const remindAt = input.remindAt === null ? null : yield* futureReminder(input.remindAt);
    const { item } = yield* service
      .setReminder({ id, remindAt })
      .pipe(Effect.mapError(fromBacklogError));
    if (item === null) return { message: "No item has that id." };
    return {
      itemId: item.id,
      message: remindAt === null ? "Reminder cleared." : `It reminds the user at ${remindAt}.`,
    };
  }
  const text = input.text?.trim();
  if (!text) return yield* failure("invalid_request", "add needs `text`.");
  const remindAt =
    input.remindAt === undefined || input.remindAt === null
      ? null
      : yield* futureReminder(input.remindAt);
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
      remindAt,
    })
    .pipe(Effect.mapError(fromBacklogError));
  return {
    itemId: item.id,
    message:
      remindAt === null
        ? "Saved to the user's To start list."
        : `Saved to the user's To start list. It reminds them at ${remindAt}.`,
  };
});

export const layer = McpToolAccess.toLayer(BacklogToolkit, {
  t3_backlog: McpToolAccess.either(
    (input) => input.action === "list",
    McpToolAccess.reads(() => list),
    McpToolAccess.actsAsCaller((input) =>
      change({
        action: input.action === "remove" || input.action === "remind" ? input.action : "add",
        ...(input.text === undefined ? {} : { text: input.text }),
        ...(input.itemId === undefined ? {} : { itemId: input.itemId }),
        ...(input.remindAt === undefined ? {} : { remindAt: input.remindAt }),
      }),
    ),
  ),
});
