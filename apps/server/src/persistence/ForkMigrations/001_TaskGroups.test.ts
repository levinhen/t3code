import { assert, it } from "@effect/vitest";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";
import { hasPendingMigrations, migrationManifest, runMigrations } from "../Migrations.ts";
import ForkTaskGroups from "./001_TaskGroups.ts";
import ForkDesigns from "./015_Designs.ts";
import ForkThreadDesigns from "./019_ThreadDesigns.ts";

const FORK_HISTORY = [
  { migration_id: 1, name: "TaskGroups" },
  { migration_id: 2, name: "OwnIndexes" },
  { migration_id: 3, name: "Rooms" },
  { migration_id: 4, name: "RoomsPhase2" },
  { migration_id: 5, name: "RoomNotice" },
  { migration_id: 6, name: "AgentFeedbackAnalysis" },
  { migration_id: 7, name: "TaskGroupEventIndex" },
  { migration_id: 8, name: "LeanEventIndexes" },
  { migration_id: 9, name: "ThreadFamilyRooms" },
  { migration_id: 10, name: "BehaviorEvents" },
  { migration_id: 11, name: "Backlog" },
  { migration_id: 12, name: "DatabaseHome" },
  { migration_id: 13, name: "BacklogReminders" },
  { migration_id: 14, name: "DesignVersions" },
  { migration_id: 15, name: "Designs" },
  { migration_id: 16, name: "CheckoutEdits" },
  { migration_id: 17, name: "DesignBoards" },
  { migration_id: 18, name: "UsageLimitSamples" },
  { migration_id: 19, name: "ThreadDesigns" },
];

// indexDefinitions also asks for the event indexes the fork drops, so one left behind fails this.
const INDEX_NAMES = [
  "fork_orchestration_events_legacy_sequence",
  "fork_projection_threads_sidebar_idx",
  "orchestration_v2_projection_threads_active_shell_idx",
  "orchestration_v2_projection_threads_task_group_idx",
];

const upstreamHistory = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const rows = yield* sql<{ readonly migration_id: number; readonly name: string }>`
    SELECT migration_id, name FROM effect_sql_migrations ORDER BY migration_id
  `;
  return rows.map((row) => [row.migration_id, row.name] as const);
});

const forkHistory = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  return yield* sql`SELECT migration_id, name FROM fork_sql_migrations ORDER BY migration_id`;
});

// Restored definitions match upstream's up to whitespace and IF NOT EXISTS.
const indexDefinitions = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const rows = yield* sql<{ readonly name: string; readonly sql: string }>`
    SELECT name, sql FROM sqlite_schema
    WHERE type = 'index' AND name IN (
      'orchestration_v2_projection_threads_active_shell_idx',
      'idx_orchestration_events_application_high_water',
      'idx_orchestration_events_application_sequence',
      'idx_orch_events_stream_sequence',
      'fork_projection_threads_sidebar_idx',
      'fork_orchestration_events_application_high_water',
      'fork_orchestration_events_task_group_sequence',
      'fork_orchestration_events_legacy_sequence',
      'orchestration_v2_projection_threads_task_group_idx'
    )
    ORDER BY name
  `;
  return rows.map((row) => ({
    name: row.name,
    sql: row.sql
      .replace(/ IF NOT EXISTS/u, "")
      .replace(/\s+/gu, " ")
      .replace(/\( /gu, "(")
      .replace(/ \)/gu, ")"),
  }));
});

const insertGroup = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    INSERT INTO projection_task_groups (task_group_id, title, color, created_at, updated_at)
    VALUES ('group', 'Runtime checks', 'cyan', '2026-11-26T00:00:00Z', '2026-11-26T00:00:00Z')
  `;
});

const field = (path: string) =>
  `CASE WHEN json_valid(payload_json) THEN json_extract(payload_json, '${path}') END`;

// What fork builds before the fork ledger left on a database: upstream's two indexes redefined.
const restoreOldForkIndexes = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const shell = yield* sql<{ readonly sql: string }>`
    SELECT sql FROM sqlite_schema WHERE name = 'orchestration_v2_projection_threads_active_shell_idx'
  `;
  yield* sql`DROP INDEX orchestration_v2_projection_threads_active_shell_idx`;
  yield* sql.unsafe(
    shell[0]!.sql.replace(
      /\)\s*WHERE deleted_at/u,
      `, ${field("$.sidebarParent.kind")}, ${field("$.sidebarParent.threadId")}, ${field("$.taskGroupId")}) WHERE deleted_at`,
    ),
  );
  yield* sql`DROP INDEX IF EXISTS idx_orchestration_events_application_high_water`;
  yield* sql`
    CREATE INDEX idx_orchestration_events_application_high_water
    ON orchestration_events(sequence)
    WHERE aggregate_kind IN ('project', 'task_group')
      OR (application_event_version = 2 AND aggregate_kind = 'thread')
  `;
  yield* sql`DROP INDEX IF EXISTS fork_projection_threads_sidebar_idx`;
  yield* sql`DROP INDEX IF EXISTS fork_orchestration_events_application_high_water`;
  yield* sql`DROP INDEX IF EXISTS fork_orchestration_events_task_group_sequence`;
});

it.layer(NodeSqliteClient.layer({ filename: ":memory:" }))("fork migrations", (it) => {
  it.effect("add task groups and fork indexes without touching upstream's ledger or indexes", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations();

      assert.deepStrictEqual(yield* upstreamHistory, migrationManifest);
      assert.deepStrictEqual(yield* forkHistory, FORK_HISTORY);
      assert.isFalse(yield* hasPendingMigrations());
      const indexes = yield* indexDefinitions;
      assert.deepStrictEqual(
        indexes.map((index) => index.name),
        INDEX_NAMES,
      );
      for (const upstream of indexes.filter((index) => !index.name.startsWith("fork_"))) {
        if (upstream.name.endsWith("task_group_idx")) continue;
        assert.notMatch(upstream.sql, /sidebarParent|taskGroupId|task_group/u);
      }
      yield* insertGroup;
      assert.deepStrictEqual(
        yield* sql`SELECT has_custom_title, archived_at, deleted_at FROM projection_task_groups`,
        [{ has_custom_title: 0, archived_at: null, deleted_at: null }],
      );
    }),
  );
});

it.effect(
  "preserves the original thread, folder and steps when upgrading a separate design thread",
  () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* ForkDesigns;
      const original = {
        thread_id: "first",
        folder: "design/checkout",
        origin_thread_id: "origin",
        steps: '[{"_tag":"Pick","round":1,"letter":"A"}]',
        created_at: "2026-12-01T00:00:00.000Z",
      };
      yield* sql`INSERT INTO fork_designs ${sql.insert(original)}`;
      yield* ForkThreadDesigns;
      assert.deepStrictEqual(yield* sql`SELECT * FROM fork_designs`, [
        { ...original, title: null },
      ]);
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
);

it.layer(NodeSqliteClient.layer({ filename: ":memory:" }))("fork index upgrade", (it) => {
  it.effect(
    "ends with upstream's index definitions where an earlier fork build replaced them",
    () =>
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const fresh = yield* runMigrations().pipe(
          Effect.andThen(indexDefinitions),
          Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" })),
        );
        // Upstream's 176 rebuilds the active shell index, so stop before it like those builds did.
        yield* runMigrations({ toMigrationInclusive: 175 });
        yield* ForkTaskGroups;
        yield* restoreOldForkIndexes;
        yield* sql`
        CREATE TABLE fork_sql_migrations (
          migration_id INTEGER PRIMARY KEY NOT NULL,
          created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
          name VARCHAR(255) NOT NULL
        )
      `;
        yield* sql`INSERT INTO fork_sql_migrations (migration_id, name) VALUES (1, 'TaskGroups')`;
        assert.isTrue(yield* hasPendingMigrations());

        yield* runMigrations();

        assert.deepStrictEqual(yield* indexDefinitions, fresh);
        assert.deepStrictEqual(yield* forkHistory, FORK_HISTORY);
      }),
  );
});

it.layer(NodeSqliteClient.layer({ filename: ":memory:" }))("fork ledger upgrade", (it) => {
  it.effect("moves task groups that older fork builds recorded as 113 without losing groups", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations({ toMigrationInclusive: 111 });
      yield* ForkTaskGroups;
      yield* insertGroup;
      yield* restoreOldForkIndexes;
      yield* sql`
        INSERT INTO effect_sql_migrations (migration_id, name)
        VALUES (112, 'SidebarParentShellIndex'), (113, 'TaskGroups')
      `;
      assert.isTrue(yield* hasPendingMigrations());

      const executed = yield* runMigrations();

      assert.deepStrictEqual(
        executed,
        migrationManifest.filter(([id]) => id >= 112),
      );
      assert.deepStrictEqual(yield* upstreamHistory, migrationManifest);
      assert.deepStrictEqual(yield* forkHistory, FORK_HISTORY);
      const indexes = yield* indexDefinitions;
      assert.deepStrictEqual(
        indexes.map((index) => index.name),
        INDEX_NAMES,
      );
      for (const upstream of indexes.filter((index) => !index.name.startsWith("fork_"))) {
        if (upstream.name.endsWith("task_group_idx")) continue;
        assert.notMatch(upstream.sql, /sidebarParent|taskGroupId|task_group/u);
      }
      assert.deepStrictEqual(yield* sql`SELECT task_group_id FROM projection_task_groups`, [
        { task_group_id: "group" },
      ]);
      assert.isFalse(yield* hasPendingMigrations());
    }),
  );
});

it.layer(NodeSqliteClient.layer({ filename: ":memory:" }))("fork ledger upgrade at 112", (it) => {
  it.effect("runs task groups on a database an older fork build left at 112", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations({ toMigrationInclusive: 111 });
      yield* restoreOldForkIndexes;
      yield* sql`
        INSERT INTO effect_sql_migrations (migration_id, name)
        VALUES (112, 'SidebarParentShellIndex')
      `;

      yield* runMigrations();

      assert.deepStrictEqual(yield* upstreamHistory, migrationManifest);
      assert.deepStrictEqual(yield* forkHistory, FORK_HISTORY);
      const indexes = yield* indexDefinitions;
      assert.deepStrictEqual(
        indexes.map((index) => index.name),
        INDEX_NAMES,
      );
      for (const upstream of indexes.filter((index) => !index.name.startsWith("fork_"))) {
        if (upstream.name.endsWith("task_group_idx")) continue;
        assert.notMatch(upstream.sql, /sidebarParent|taskGroupId|task_group/u);
      }
      yield* insertGroup;
    }),
  );
});
