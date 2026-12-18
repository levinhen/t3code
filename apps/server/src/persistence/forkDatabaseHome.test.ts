import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as SqlClient from "effect/sql/SqlClient";

import { claimingDatabaseHome } from "./forkDatabaseHome.ts";
import * as SqlitePersistence from "./Sqlite.ts";

const serve = (dbPath: string) =>
  Effect.scoped(Layer.build(claimingDatabaseHome(SqlitePersistence.layerFromPath)(dbPath)));

const withDatabase = <A, E, R>(dbPath: string, effect: Effect.Effect<A, E, R>) =>
  effect.pipe(Effect.provide(SqlitePersistence.layerFromPath(dbPath)));

const addLiveWork = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const settle = JSON.stringify([
    {
      id: "teardown",
      name: "Teardown",
      command: "./teardown",
      icon: "configure",
      runOnSettle: true,
    },
    {
      id: "clean",
      name: "Clean",
      command: "./clean",
      icon: "configure",
      runOnWorktreeRemove: true,
    },
  ]);
  yield* sql`INSERT INTO projection_projects
    (project_id, title, workspace_root, scripts_json, created_at, updated_at, deleted_at)
    VALUES ('project', 'Project', '/tmp/project', ${settle}, '2026-08-01', '2026-08-01', NULL)`;
  const watched = JSON.stringify({
    pullRequests: [{ url: "https://github.com/owner/repo/pull/7", watch: { wakes: 0 } }],
  });
  for (const [threadId, status, payload] of [
    ["running-thread", "running", "{}"],
    ["stopped-thread", "completed", watched],
  ] as const) {
    yield* sql`INSERT INTO orchestration_v2_projection_threads
      (thread_id, project_id, title, default_provider, runtime_mode, interaction_mode, created_at, updated_at, payload_json)
      VALUES (${threadId}, 'project', ${threadId}, 'claudeAgent', 'full-access', 'default', '2026-08-01', '2026-08-01', ${payload})`;
    yield* sql`INSERT INTO orchestration_v2_projection_runs
      (run_id, thread_id, ordinal, provider, status, requested_at, payload_json)
      VALUES (${`run-${threadId}`}, ${threadId}, 1, 'claudeAgent', ${status}, '2026-08-01', '{}')`;
  }
  yield* sql`INSERT INTO scheduled_tasks
    (task_id, title, prompt, enabled, schedule_json, project_id, workspace_strategy_json,
      model_selection_json, runtime_mode, interaction_mode, created_by, creation_source,
      created_at, updated_at, last_run_status, run_count)
    VALUES ('task-1', 'Janitor', 'Run it', 1, '{}', 'project', '{}', '{}',
      'full-access', 'default', 'user', 'user', '2026-08-01', '2026-08-01', 'never', 0)`;
});

const readState = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const threads = yield* sql<{ thread_id: string }>`
    SELECT thread_id FROM orchestration_v2_projection_threads ORDER BY thread_id`;
  const [counts] = yield* sql<{ tasks: number; watches: number; hooks: number }>`
    SELECT
      (SELECT COUNT(*) FROM scheduled_tasks) AS tasks,
      (SELECT COUNT(*) FROM orchestration_v2_projection_threads
        WHERE json_extract(payload_json, '$.pullRequests[0].watch') IS NOT NULL) AS watches,
      (SELECT COUNT(*) FROM projection_projects, json_each(scripts_json) AS script
        WHERE json_extract(script.value, '$.runOnSettle') IS NOT NULL
          OR json_extract(script.value, '$.runOnWorktreeRemove') IS NOT NULL) AS hooks`;
  const [home] = yield* sql<{ path: string }>`SELECT path FROM fork_database_home`;
  return { threads: threads.map((row) => row.thread_id), ...counts, home: home?.path };
});

it.layer(Layer.merge(NodeServices.layer, NodeCrypto.layerDigest))("fork database home", (it) => {
  it.effect("cleans a raw copy on its first start and leaves the original as it was", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const dir = yield* fs.realPath(
        yield* fs.makeTempDirectoryScoped({ prefix: "t3-fork-database-home-" }),
      );
      const live = path.join(dir, "live", "userdata", "statev2.sqlite");
      const copy = path.join(dir, "dev", "userdata", "statev2.sqlite");
      yield* serve(live);
      yield* withDatabase(live, addLiveWork);
      yield* fs.makeDirectory(path.dirname(copy), { recursive: true });
      yield* fs.copyFile(live, copy);

      yield* serve(copy);
      yield* serve(live);

      assert.deepStrictEqual(yield* withDatabase(copy, readState), {
        threads: ["stopped-thread"],
        tasks: 0,
        watches: 0,
        hooks: 0,
        home: copy,
      });
      assert.deepStrictEqual(yield* withDatabase(live, readState), {
        threads: ["running-thread", "stopped-thread"],
        tasks: 1,
        watches: 1,
        hooks: 2,
        home: live,
      });
    }),
  );

  it.effect("claims a home moved away from its old path without dropping anything", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const dir = yield* fs.realPath(
        yield* fs.makeTempDirectoryScoped({ prefix: "t3-fork-database-home-moved-" }),
      );
      const before = path.join(dir, "old", "userdata", "statev2.sqlite");
      const after = path.join(dir, "new", "userdata", "statev2.sqlite");
      yield* serve(before);
      yield* withDatabase(before, addLiveWork);
      yield* fs.makeDirectory(path.dirname(after), { recursive: true });
      yield* fs.rename(before, after);

      yield* serve(after);

      assert.deepStrictEqual(yield* withDatabase(after, readState), {
        threads: ["running-thread", "stopped-thread"],
        tasks: 1,
        watches: 1,
        hooks: 2,
        home: after,
      });
    }),
  );
});
