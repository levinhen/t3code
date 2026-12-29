// Work the user means to start later: the status board's "To start" column. Starting an item opens
// a new thread on the client, which then removes the item. A reminder is only a time on the item:
// clients compare it with their clock, so nothing on the server wakes for it.
import { BacklogError, BacklogItemId, type BacklogAddInput, type BacklogItem, type BacklogRemoveInput, type BacklogRemoveResult, type BacklogSetReminderInput, type BacklogSetReminderResult, type BacklogSnapshot } from "@t3tools/contracts/backlog";
import { ProjectId, TaskGroupId, ThreadId } from "@t3tools/contracts/baseSchemas";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as PubSub from "effect/PubSub";
import * as Stream from "effect/Stream";
import * as SqlClient from "effect/sql/SqlClient";

import * as ProjectStore from "../orchestration-v2/ProjectStore.ts";

interface ItemRow {
  readonly id: string;
  readonly text: string;
  readonly project_id: string;
  readonly task_group_id: string | null;
  readonly source_thread_id: string | null;
  readonly created_at: string;
  readonly remind_at: string | null;
}

const itemOf = (row: ItemRow): BacklogItem => ({
  id: BacklogItemId.make(row.id),
  text: row.text,
  projectId: ProjectId.make(row.project_id),
  taskGroupId: row.task_group_id === null ? null : TaskGroupId.make(row.task_group_id),
  sourceThreadId: row.source_thread_id === null ? null : ThreadId.make(row.source_thread_id),
  createdAt: row.created_at,
  remindAt: row.remind_at,
});

const unavailable = (cause: unknown) => new BacklogError({ reason: "unavailable", cause });

/** The time as UTC ISO, so clients and SQLite compare it as text. */
const reminderTime = (remindAt: string | null | undefined) => {
  if (remindAt === null || remindAt === undefined) return Effect.succeed(null);
  const parsed = DateTime.make(remindAt);
  return Option.isSome(parsed)
    ? Effect.succeed(DateTime.formatIso(parsed.value))
    : Effect.fail(new BacklogError({ reason: "invalid-time" }));
};

export class Backlog extends Context.Service<
  Backlog,
  {
    readonly list: () => Effect.Effect<BacklogSnapshot, BacklogError>;
    /** The list now, then again after every change. */
    readonly subscribe: () => Stream.Stream<BacklogSnapshot, BacklogError>;
    readonly add: (input: BacklogAddInput) => Effect.Effect<BacklogItem, BacklogError>;
    readonly remove: (
      input: BacklogRemoveInput,
    ) => Effect.Effect<BacklogRemoveResult, BacklogError>;
    readonly setReminder: (
      input: BacklogSetReminderInput,
    ) => Effect.Effect<BacklogSetReminderResult, BacklogError>;
  }
>()("t3/backlog/Backlog") {}

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const projects = yield* ProjectStore.ProjectStoreV2;
  const random = yield* SecureRandom.SecureRandom;
  const changes = yield* PubSub.sliding<void>(1);

  const list = Effect.fn("Backlog.list")(function* () {
    const rows = yield* sql<ItemRow>`
      SELECT id, text, project_id, task_group_id, source_thread_id, created_at, remind_at
      FROM fork_backlog_items
      ORDER BY created_at DESC, id DESC
    `.pipe(Effect.mapError(unavailable));
    return { items: rows.map(itemOf) };
  });

  const subscribe = () =>
    Stream.unwrap(
      Effect.gen(function* () {
        // Subscribe before reading so a change during the read still reaches the stream.
        const subscription = yield* PubSub.subscribe(changes);
        return Stream.concat(
          Stream.fromEffect(list()),
          Stream.fromSubscription(subscription).pipe(Stream.mapEffect(() => list())),
        );
      }),
    );

  const add = Effect.fn("Backlog.add")(function* (input: BacklogAddInput) {
    const project = yield* projects.get(input.projectId).pipe(Effect.mapError(unavailable));
    if (Option.isNone(project)) {
      return yield* new BacklogError({ reason: "unknown-project" });
    }
    const item: BacklogItem = {
      id: BacklogItemId.make(yield* random.uuidV4().pipe(Effect.mapError(unavailable))),
      text: input.text,
      projectId: input.projectId,
      taskGroupId: input.taskGroupId ?? null,
      sourceThreadId: input.sourceThreadId ?? null,
      createdAt: DateTime.formatIso(yield* DateTime.now),
      remindAt: yield* reminderTime(input.remindAt),
    };
    yield* sql`INSERT INTO fork_backlog_items ${sql.insert({
      id: item.id,
      text: item.text,
      project_id: item.projectId,
      task_group_id: item.taskGroupId,
      source_thread_id: item.sourceThreadId,
      created_at: item.createdAt,
      remind_at: item.remindAt ?? null,
    })}`.pipe(Effect.mapError(unavailable));
    yield* PubSub.publish(changes, undefined);
    return item;
  });

  const remove = Effect.fn("Backlog.remove")(function* (input: BacklogRemoveInput) {
    const rows = yield* sql<ItemRow>`
      DELETE FROM fork_backlog_items WHERE id = ${input.id}
      RETURNING id, text, project_id, task_group_id, source_thread_id, created_at, remind_at
    `.pipe(Effect.mapError(unavailable));
    const [row] = rows;
    if (row === undefined) return { item: null };
    yield* PubSub.publish(changes, undefined);
    return { item: itemOf(row) };
  });

  const setReminder = Effect.fn("Backlog.setReminder")(function* (input: BacklogSetReminderInput) {
    const remindAt = yield* reminderTime(input.remindAt);
    const rows = yield* sql<ItemRow>`
      UPDATE fork_backlog_items SET remind_at = ${remindAt} WHERE id = ${input.id}
      RETURNING id, text, project_id, task_group_id, source_thread_id, created_at, remind_at
    `.pipe(Effect.mapError(unavailable));
    const [row] = rows;
    if (row === undefined) return { item: null };
    yield* PubSub.publish(changes, undefined);
    return { item: itemOf(row) };
  });

  return Backlog.of({ list, subscribe, add, remove, setReminder });
});

export const layer = Layer.effect(Backlog, make);
