import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  // saved_at and seen_at are epoch milliseconds; the version seen last is the one the file held.
  yield* sql`CREATE TABLE IF NOT EXISTS fork_design_versions (
    version_id INTEGER PRIMARY KEY AUTOINCREMENT,
    path TEXT NOT NULL,
    change TEXT NOT NULL,
    saved_at INTEGER NOT NULL,
    seen_at INTEGER NOT NULL,
    contents TEXT NOT NULL
  )`;
  yield* sql`CREATE INDEX IF NOT EXISTS fork_design_versions_path
    ON fork_design_versions (path, seen_at)`;
});
