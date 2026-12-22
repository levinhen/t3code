import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`CREATE TABLE IF NOT EXISTS fork_designs (
    thread_id TEXT PRIMARY KEY,
    folder TEXT NOT NULL,
    origin_thread_id TEXT,
    steps TEXT NOT NULL,
    created_at TEXT NOT NULL
  )`;
});
