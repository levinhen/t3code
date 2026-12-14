import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  // The user's own interactions, kept on this machine for them to analyze; nothing sends them.
  yield* sql`CREATE TABLE IF NOT EXISTS fork_behavior_events (
    id INTEGER PRIMARY KEY,
    created_at TEXT NOT NULL,
    event TEXT NOT NULL,
    thread_id TEXT,
    run_id TEXT,
    data TEXT NOT NULL
  )`;
});
