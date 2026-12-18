import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";

// Every kind startup recovery resumes, so a copied family never starts work by itself. The record
// fails typecheck when a kind is added and not listed here.
const RECOVERY_KIND_SET = {
  "queued-runs": true,
  runtime: true,
  "restart-continuations": true,
  "subagent-results": true,
  "delegated-completions": true,
  "unread-steers": true,
} satisfies Record<ProjectionStore.ProjectionRecoveryKind, true>;
const RECOVERY_KINDS = Object.keys(
  RECOVERY_KIND_SET,
) as ReadonlyArray<ProjectionStore.ProjectionRecoveryKind>;

export const CLEARED_TABLES: ReadonlyArray<string> = [
  "scheduled_tasks",
  "orchestration_v2_effect_outbox",
  "orchestration_v2_thread_launch_workflows",
  "orchestration_command_receipts",
  "provider_session_runtime",
  "fork_database_home",
  "auth_sessions",
  "auth_pairing_links",
  "peer_environment_links",
];

export const PROVIDER_SESSIONS_TABLE = "orchestration_v2_projection_provider_sessions";

/**
 * Threads a server started on this database would resume by itself: every startup recovery kind,
 * plus latest-run failures and recovery choices, which usage-limit recovery can resume.
 */
export const resumableThreadIds = Effect.fn("resumableDevDbThreadIds")(function* () {
  const sql = yield* SqlClient.SqlClient;
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const recovery = yield* Effect.forEach(RECOVERY_KINDS, (kind) =>
    projections.getRecoveryThreadIds(kind),
  );
  const failedOrRecovering = yield* sql<{ thread_id: string }>`
    SELECT r.thread_id FROM orchestration_v2_projection_runs r
    WHERE r.status = 'failed' AND r.ordinal = (
      SELECT MAX(latest.ordinal) FROM orchestration_v2_projection_runs latest
      WHERE latest.thread_id = r.thread_id)
    UNION
    SELECT thread_id FROM orchestration_v2_projection_threads
    WHERE json_extract(payload_json, '$.limitRecovery') IS NOT NULL`;
  return [
    ...new Set<string>([...recovery.flat(), ...failedOrRecovering.map((row) => row.thread_id)]),
  ];
});

/** Deletes, in place, the whole families of `resumable` threads, keeping sessions kept threads bind. */
export const dropFamilies = Effect.fn("dropResumableFamilies")(function* (
  resumable: ReadonlyArray<string>,
) {
  if (resumable.length === 0) return;
  const sql = yield* SqlClient.SqlClient;
  yield* sql`DROP TABLE IF EXISTS temp.resumable_families`;
  yield* sql`CREATE TEMP TABLE resumable_families (thread_id TEXT PRIMARY KEY)`;
  yield* sql`INSERT OR IGNORE INTO resumable_families
    SELECT family.thread_id FROM orchestration_v2_projection_threads family
    WHERE COALESCE(json_extract(family.payload_json, '$.lineage.rootThreadId'), family.thread_id) IN (
      SELECT COALESCE(json_extract(payload_json, '$.lineage.rootThreadId'), thread_id)
      FROM orchestration_v2_projection_threads WHERE thread_id IN ${sql.in(resumable)})`;
  yield* sql.withTransaction(
    Effect.gen(function* () {
      for (const { name } of yield* sql<{ name: string }>`
        SELECT m.name FROM sqlite_master m, pragma_table_info(m.name) c
        WHERE m.type = 'table' AND c.name = 'thread_id'
          AND m.name <> ${PROVIDER_SESSIONS_TABLE}`) {
        yield* sql`DELETE FROM ${sql(name)}
          WHERE thread_id IN (SELECT thread_id FROM resumable_families)`;
      }
      // A session a kept thread still binds stays, as pruning keeps it.
      yield* sql`DELETE FROM ${sql(PROVIDER_SESSIONS_TABLE)}
        WHERE thread_id IN (SELECT thread_id FROM resumable_families)
          AND provider_session_id NOT IN (
            SELECT provider_session_id FROM orchestration_v2_projection_provider_session_bindings
            WHERE thread_id NOT IN (SELECT thread_id FROM resumable_families)
          )`;
      yield* sql`DELETE FROM orchestration_v2_projection_context_transfers
        WHERE source_thread_id IN (SELECT thread_id FROM resumable_families)
           OR target_thread_id IN (SELECT thread_id FROM resumable_families)`;
      yield* sql`DELETE FROM orchestration_events WHERE aggregate_kind = 'thread'
        AND stream_id IN (SELECT thread_id FROM resumable_families)`;
    }),
  );
  yield* sql`DROP TABLE temp.resumable_families`;
});

/** Stops what copied rows would start in the original's name: PR watches, settle scripts, pending work. */
export const stopCopiedWork = Effect.fn("stopCopiedWork")(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`UPDATE orchestration_v2_projection_threads
    SET payload_json = json_set(payload_json, '$.pullRequests', json((
      SELECT json_group_array(json_remove(link.value, '$.watch') ORDER BY link.key)
      FROM json_each(payload_json, '$.pullRequests') AS link)))
    WHERE EXISTS (
      SELECT 1 FROM json_each(payload_json, '$.pullRequests') AS link
      WHERE json_extract(link.value, '$.watch') IS NOT NULL)`;
  // Copied threads keep their real worktree paths, where a settle or delete action would run.
  yield* sql`UPDATE projection_projects
    SET scripts_json = (
      SELECT json_group_array(
        json_remove(script.value, '$.runOnSettle', '$.runOnWorktreeRemove') ORDER BY script.key)
      FROM json_each(scripts_json) AS script)
    WHERE EXISTS (
      SELECT 1 FROM json_each(scripts_json) AS script
      WHERE json_extract(script.value, '$.runOnSettle') IS NOT NULL
        OR json_extract(script.value, '$.runOnWorktreeRemove') IS NOT NULL)`;
  const existing = new Set(
    (yield* sql<{ name: string }>`SELECT name FROM sqlite_master WHERE type = 'table'`).map(
      (row) => row.name,
    ),
  );
  for (const table of CLEARED_TABLES) {
    if (existing.has(table)) yield* sql`DELETE FROM ${sql(table)}`;
  }
});

export class CopiedDatabaseError extends Schema.TaggedError<CopiedDatabaseError>()(
  "CopiedDatabaseError",
  { databasePath: Schema.String, homePath: Schema.String, threads: Schema.Number },
) {
  override get message(): string {
    return `${this.databasePath} is a copy of ${this.homePath}, and ${this.threads} threads a server would resume on its own are still in it after cleanup, so this server did not start: it would resume them on the original's provider sessions and stop the turns running there.`;
  }
}

const cleanCopy = Effect.fn("ForkDatabaseHome.cleanCopy")(function* (
  here: string,
  homePath: string,
) {
  const sql = yield* SqlClient.SqlClient;
  const resumable = yield* resumableThreadIds();
  yield* dropFamilies(resumable);
  yield* sql.withTransaction(stopCopiedWork());
  const left = yield* resumableThreadIds();
  if (left.length > 0) {
    return yield* new CopiedDatabaseError({
      databasePath: here,
      homePath,
      threads: left.length,
    });
  }
  yield* Effect.logWarning(
    `${here} is a copy of ${homePath}. Before serving it, dropped the ${resumable.length} threads (with their families) a server would resume there, schedules, PR watches and settle scripts, so it never continues the original's work.`,
  );
}, Effect.provide(ProjectionStore.layer.pipe(Layer.provide(NodeCrypto.layerDigest))));

/**
 * A database remembers the path a server first served it from. Served from another path while the
 * original is still there, it is a raw copy holding the original's running turns, schedules and
 * watches: its first server drops the thread families it would resume and the pending work, as a
 * `migrate-dev-db` seed has them dropped, then claims the copy. A home moved away is just claimed.
 */
const claimDatabaseHome = Effect.fn("ForkDatabaseHome.claim")(function* (dbPath: string) {
  const sql = yield* SqlClient.SqlClient;
  const fs = yield* FileSystem.FileSystem;
  const platform = yield* HostProcess.Platform;
  const here = yield* fs.realPath(dbPath);
  const comparable = (file: string) => (platform === "linux" ? file : file.toLowerCase());
  const [home] = yield* sql<{ readonly path: string }>`SELECT path FROM fork_database_home`;
  if (home !== undefined && comparable(home.path) === comparable(here)) return;
  if (home !== undefined && (yield* fs.exists(home.path))) yield* cleanCopy(here, home.path);
  yield* sql`INSERT INTO fork_database_home (id, path) VALUES (1, ${here})
    ON CONFLICT (id) DO UPDATE SET path = excluded.path`;
});

/** Runs the claim once the database layer has opened and migrated `dbPath`. */
export const claimingDatabaseHome =
  <E, R>(fromPath: (dbPath: string) => Layer.Layer<SqlClient.SqlClient, E, R>) =>
  (dbPath: string) =>
    Layer.provideMerge(Layer.effectDiscard(claimDatabaseHome(dbPath)), fromPath(dbPath));
