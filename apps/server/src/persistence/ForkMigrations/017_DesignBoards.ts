import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  // Each screen in `screens` names the thread that makes it, which has its own row in fork_designs.
  yield* sql`CREATE TABLE IF NOT EXISTS fork_design_boards (
    thread_id TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    folder TEXT NOT NULL,
    screens TEXT NOT NULL,
    lead TEXT,
    created_at TEXT NOT NULL
  )`;
});
