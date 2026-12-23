import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

// Who wrote each uncommitted file, and the turn in which a thread was last stopped before writing
// one that holds somebody else's edits.
export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    CREATE TABLE IF NOT EXISTS fork_checkout_edits (
      path TEXT NOT NULL,
      thread_id TEXT NOT NULL,
      head_blob TEXT NOT NULL,
      written_at TEXT NOT NULL,
      PRIMARY KEY (path, thread_id)
    ) WITHOUT ROWID
  `;
  yield* sql`
    CREATE TABLE IF NOT EXISTS fork_checkout_stops (
      thread_id TEXT PRIMARY KEY,
      turn_key TEXT NOT NULL,
      stopped_at TEXT NOT NULL
    ) WITHOUT ROWID
  `;
});
