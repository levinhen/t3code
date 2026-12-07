import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

// Every index on orchestration_events costs each event write its own pages. Application reads walk
// the rowid, V2 thread reads use the agent stream index, and the legacy prune scans an index that
// new (V2) events never enter.
export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`DROP INDEX IF EXISTS idx_orchestration_events_application_high_water`;
  yield* sql`DROP INDEX IF EXISTS idx_orchestration_events_application_sequence`;
  yield* sql`DROP INDEX IF EXISTS idx_orch_events_stream_sequence`;
  yield* sql`DROP INDEX IF EXISTS fork_orchestration_events_task_group_sequence`;
  yield* sql`
    CREATE INDEX IF NOT EXISTS fork_orchestration_events_legacy_sequence
    ON orchestration_events(sequence)
    WHERE application_event_version = 1
  `;
});
