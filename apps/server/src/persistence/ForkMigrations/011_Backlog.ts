import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`CREATE TABLE IF NOT EXISTS fork_backlog_items (
    id TEXT PRIMARY KEY,
    text TEXT NOT NULL,
    project_id TEXT NOT NULL,
    task_group_id TEXT,
    source_thread_id TEXT,
    created_at TEXT NOT NULL
  )`;
  // The latest suggest_next_steps offer per thread; the in-memory card store forgets it on restart.
  yield* sql`CREATE TABLE IF NOT EXISTS fork_next_step_offers (
    thread_id TEXT PRIMARY KEY,
    run_id TEXT NOT NULL,
    steps TEXT NOT NULL,
    offered_at TEXT NOT NULL,
    closed_at TEXT
  )`;
});
