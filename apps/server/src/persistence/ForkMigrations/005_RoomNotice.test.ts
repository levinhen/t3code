import { assert, it } from "@effect/vitest";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";
import { runMigrations } from "../Migrations.ts";

const NOW = "2026-12-01T00:00:00.000Z";

const insertRoom = (roomId: string, goal: string | null) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`
      INSERT INTO fork_room_state (task_group_id, status, goal_seq, created_at, updated_at)
      VALUES (${roomId}, 'active', ${goal === null ? null : 1}, ${NOW}, ${NOW})
    `;
    if (goal === null) return;
    yield* sql`
      INSERT INTO fork_room_messages (
        message_id, task_group_id, seq, author_kind, kind, mentions_json, text, request_hash, created_at
      ) VALUES (${`${roomId}:1`}, ${roomId}, 1, 'user', 'request', '[]', ${goal}, 'hash', ${NOW})
    `;
  });

it.layer(NodeSqliteClient.layer({ filename: ":memory:" }))("room notice migration", (it) => {
  it.effect("turns each room's goal into its notice, without the goal's leading mentions", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations();
      // Back to the rooms a build before the notice left.
      for (const column of ["notice", "notice_revision", "notice_updated_at"]) {
        yield* sql`ALTER TABLE fork_room_state DROP COLUMN ${sql(column)}`;
      }
      yield* sql`ALTER TABLE fork_room_members DROP COLUMN display_name`;
      yield* sql`DROP TABLE fork_agent_feedback_analysis`;
      yield* sql`DROP TABLE fork_backlog_items`;
      yield* sql`DELETE FROM fork_sql_migrations WHERE migration_id >= 5`;
      yield* insertRoom("mentioned", "@claude-7  Color each member's name.");
      yield* insertRoom("plain", "Ship the session TTL change.");
      yield* insertRoom("only-mentions", "@codex @gemini");
      yield* insertRoom("no-goal", null);

      yield* runMigrations();

      assert.deepStrictEqual(
        yield* sql`
          SELECT task_group_id, notice, notice_revision, notice_updated_at
          FROM fork_room_state ORDER BY task_group_id
        `,
        [
          {
            task_group_id: "mentioned",
            notice: "Color each member's name.",
            notice_revision: 1,
            notice_updated_at: NOW,
          },
          { task_group_id: "no-goal", notice: "", notice_revision: 0, notice_updated_at: null },
          {
            task_group_id: "only-mentions",
            notice: "",
            notice_revision: 0,
            notice_updated_at: null,
          },
          {
            task_group_id: "plain",
            notice: "Ship the session TTL change.",
            notice_revision: 1,
            notice_updated_at: NOW,
          },
        ],
      );
    }),
  );
});
