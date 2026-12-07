import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`DROP INDEX IF EXISTS fork_room_members_thread_idx`;
  // A main thread may belong to its task group's room and its own private thread family.
  yield* sql`CREATE UNIQUE INDEX IF NOT EXISTS fork_room_members_group_thread_idx
    ON fork_room_members(thread_id) WHERE left_at IS NULL AND substr(task_group_id, 1, 14) <> 'thread-family:'`;
  yield* sql`CREATE UNIQUE INDEX IF NOT EXISTS fork_room_members_family_thread_idx
    ON fork_room_members(thread_id) WHERE left_at IS NULL AND substr(task_group_id, 1, 14) = 'thread-family:'`;
});
