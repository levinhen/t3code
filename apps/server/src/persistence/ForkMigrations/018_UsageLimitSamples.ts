import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  // One row each time a provider's limit window moved, kept on this machine; nothing sends them.
  yield* sql`CREATE TABLE IF NOT EXISTS fork_usage_limit_samples (
    id INTEGER PRIMARY KEY,
    checked_at TEXT NOT NULL,
    driver TEXT NOT NULL,
    instance_id TEXT NOT NULL,
    account TEXT,
    window_id TEXT NOT NULL,
    window_kind TEXT NOT NULL,
    used_percent REAL NOT NULL,
    resets_at TEXT
  )`;
});
