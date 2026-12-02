import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  // Which thread analyzed each agent_feedback report; kept off upstream's table.
  yield* sql`CREATE TABLE fork_agent_feedback_analysis (
    report_id TEXT PRIMARY KEY,
    thread_id TEXT NOT NULL,
    started_at TEXT NOT NULL
  )`;
});
