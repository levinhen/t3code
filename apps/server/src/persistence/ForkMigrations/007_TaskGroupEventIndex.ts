import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

// Project and V2 thread events read through upstream's high-water index, so the fork's copy of it
// only cost every event write an extra index page.
export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`DROP INDEX IF EXISTS fork_orchestration_events_application_high_water`;
  yield* sql`
    CREATE INDEX IF NOT EXISTS fork_orchestration_events_task_group_sequence
    ON orchestration_events(sequence)
    WHERE aggregate_kind = 'task_group'
  `;
});
