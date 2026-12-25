import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

// A thread can run `/design` more than once, each in its own folder with its own title.
export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`CREATE TABLE fork_designs_next (
    folder TEXT NOT NULL,
    thread_id TEXT NOT NULL,
    title TEXT,
    origin_thread_id TEXT,
    steps TEXT NOT NULL,
    created_at TEXT NOT NULL,
    PRIMARY KEY (thread_id, folder)
  )`;
  yield* sql`
    INSERT INTO fork_designs_next (folder, thread_id, title, origin_thread_id, steps, created_at)
    SELECT folder, thread_id, NULL, origin_thread_id, steps, created_at FROM fork_designs
  `;
  yield* sql`DROP TABLE fork_designs`;
  yield* sql`ALTER TABLE fork_designs_next RENAME TO fork_designs`;
  yield* sql`CREATE INDEX fork_designs_thread_idx ON fork_designs (thread_id, created_at DESC)`;
});
