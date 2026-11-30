import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  yield* sql`
    CREATE TABLE fork_room_state (
      task_group_id TEXT PRIMARY KEY,
      status TEXT NOT NULL,
      version INTEGER NOT NULL DEFAULT 0,
      last_operation_id TEXT,
      last_seq INTEGER NOT NULL DEFAULT 0,
      paused_at TEXT,
      pause_reason TEXT,
      goal_seq INTEGER,
      budget_per_batch INTEGER NOT NULL DEFAULT 8,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    )
  `;
  yield* sql`
    CREATE TABLE fork_room_batches (
      task_group_id TEXT NOT NULL,
      batch_seq INTEGER NOT NULL,
      granted INTEGER NOT NULL,
      used INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (task_group_id, batch_seq)
    )
  `;
  yield* sql`
    CREATE TABLE fork_room_messages (
      message_id TEXT PRIMARY KEY,
      task_group_id TEXT NOT NULL,
      seq INTEGER NOT NULL,
      author_kind TEXT NOT NULL,
      author_thread_id TEXT,
      author_generation INTEGER,
      author_handle TEXT,
      author_model TEXT,
      source_run_id TEXT,
      kind TEXT NOT NULL,
      reply_to_seq INTEGER,
      mentions_json TEXT NOT NULL,
      batch_seq INTEGER,
      text TEXT NOT NULL,
      system_kind TEXT,
      system_args_json TEXT,
      request_hash TEXT NOT NULL,
      created_at TEXT NOT NULL,
      UNIQUE (task_group_id, seq)
    )
  `;
  yield* sql`
    CREATE TABLE fork_room_members (
      task_group_id TEXT NOT NULL,
      thread_id TEXT NOT NULL,
      generation INTEGER NOT NULL,
      handle TEXT NOT NULL,
      joined_seq INTEGER NOT NULL,
      delivered_seq INTEGER NOT NULL,
      muted_at TEXT,
      joined_at TEXT NOT NULL,
      left_at TEXT,
      PRIMARY KEY (task_group_id, thread_id, generation)
    )
  `;
  yield* sql`
    CREATE UNIQUE INDEX fork_room_members_handle_idx
    ON fork_room_members(task_group_id, handle) WHERE left_at IS NULL
  `;
  yield* sql`
    CREATE UNIQUE INDEX fork_room_members_current_idx
    ON fork_room_members(task_group_id, thread_id) WHERE left_at IS NULL
  `;
  // A thread is a current member of at most one room; MCP requests look it up by thread.
  yield* sql`
    CREATE UNIQUE INDEX fork_room_members_thread_idx
    ON fork_room_members(thread_id) WHERE left_at IS NULL
  `;
  yield* sql`
    CREATE TABLE fork_room_wakes (
      task_group_id TEXT NOT NULL,
      seq INTEGER NOT NULL,
      thread_id TEXT NOT NULL,
      generation INTEGER NOT NULL,
      batch_seq INTEGER,
      sender_limits_json TEXT,
      status TEXT NOT NULL,
      delivery_id TEXT,
      reason TEXT,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (task_group_id, seq, thread_id, generation)
    )
  `;
  yield* sql`
    CREATE INDEX fork_room_wakes_open_idx
    ON fork_room_wakes(task_group_id, thread_id, generation, status)
  `;
  // The delivery worker's queue: wakes not yet in any delivery.
  yield* sql`
    CREATE INDEX fork_room_wakes_pending_idx
    ON fork_room_wakes(task_group_id, thread_id, generation)
    WHERE status = 'reserved' AND delivery_id IS NULL
  `;
  yield* sql`
    CREATE TABLE fork_room_deliveries (
      delivery_id TEXT PRIMARY KEY,
      task_group_id TEXT NOT NULL,
      thread_id TEXT NOT NULL,
      generation INTEGER NOT NULL,
      from_seq INTEGER NOT NULL,
      through_seq INTEGER NOT NULL,
      body TEXT NOT NULL,
      status TEXT NOT NULL,
      room_version INTEGER NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    )
  `;
  yield* sql`
    CREATE UNIQUE INDEX fork_room_deliveries_open_idx
    ON fork_room_deliveries(task_group_id, thread_id, generation)
    WHERE status IN ('claimed', 'sent')
  `;
  yield* sql`
    CREATE INDEX fork_room_deliveries_unfinished_idx
    ON fork_room_deliveries(status) WHERE status IN ('claimed', 'sent', 'consumed')
  `;
  // Guest sharing asks whether a thread's history holds room content.
  yield* sql`
    CREATE INDEX fork_room_deliveries_thread_idx ON fork_room_deliveries(thread_id, status)
  `;
});
