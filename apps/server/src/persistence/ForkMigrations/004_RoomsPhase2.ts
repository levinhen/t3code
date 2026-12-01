import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  // A steer joins the member's running room turn instead of starting one.
  yield* sql`ALTER TABLE fork_room_deliveries ADD COLUMN mode TEXT NOT NULL DEFAULT 'start'`;
  yield* sql`ALTER TABLE fork_room_deliveries ADD COLUMN target_run_id TEXT`;
  // The user's read position, and the newest message someone else posted.
  yield* sql`ALTER TABLE fork_room_state ADD COLUMN read_seq INTEGER NOT NULL DEFAULT 0`;
  yield* sql`ALTER TABLE fork_room_state ADD COLUMN activity_seq INTEGER NOT NULL DEFAULT 0`;
  // Files the user attached to a message, and the ones a delivery froze to send with its digest.
  yield* sql`ALTER TABLE fork_room_messages ADD COLUMN attachments_json TEXT`;
  yield* sql`ALTER TABLE fork_room_deliveries ADD COLUMN attachments_json TEXT`;
  // When a request's recipient was reminded once after ending without a reply.
  yield* sql`ALTER TABLE fork_room_wakes ADD COLUMN nudged_at TEXT`;
});
