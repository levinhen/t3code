import { roomNoticeSeed } from "@t3tools/contracts/room";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  // The notice replaces the goal, a pinned message; goal_seq stays but nothing reads it.
  yield* sql`ALTER TABLE fork_room_state ADD COLUMN notice TEXT NOT NULL DEFAULT ''`;
  yield* sql`ALTER TABLE fork_room_state ADD COLUMN notice_revision INTEGER NOT NULL DEFAULT 0`;
  yield* sql`ALTER TABLE fork_room_state ADD COLUMN notice_updated_at TEXT`;
  const goals = yield* sql<{
    readonly task_group_id: string;
    readonly text: string;
    readonly updated_at: string;
  }>`
    SELECT s.task_group_id, m.text, s.updated_at
    FROM fork_room_state s
    JOIN fork_room_messages m ON m.task_group_id = s.task_group_id AND m.seq = s.goal_seq
  `;
  for (const goal of goals) {
    const notice = roomNoticeSeed(goal.text);
    if (notice.length === 0) continue;
    yield* sql`
      UPDATE fork_room_state
      SET notice = ${notice}, notice_revision = 1, notice_updated_at = ${goal.updated_at}
      WHERE task_group_id = ${goal.task_group_id}
    `;
  }
  yield* sql`ALTER TABLE fork_room_members ADD COLUMN display_name TEXT`;
});
