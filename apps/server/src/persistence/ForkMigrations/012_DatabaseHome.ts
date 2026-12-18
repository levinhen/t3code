import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`CREATE TABLE IF NOT EXISTS fork_database_home (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    path TEXT NOT NULL
  )`;
});
